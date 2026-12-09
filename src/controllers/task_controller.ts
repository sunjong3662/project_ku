import type { Request, Response } from "express";
import mongoose from "mongoose";
import Project, { projectRepository } from "../models/project_model.js";
import Task from "../models/task_model.js";
import { lockProject, projectMemberIds, projectPeople } from "../module/project_access.js";
import { notifyProject } from "../module/project_events.js";
import {
  getBranches, getCommits, GitHubApiError,
} from "../module/github_module.js";
import {
  readUploadedPhoto, sendTaskPhoto,
} from "../middlewares/upload_middleware.js";

type TaskRequest = Request<{ id: string }>;
type TaskResponse = Response<unknown, {
  project: InstanceType<typeof Project>;
  task: InstanceType<typeof Task>;
  currentUser: { _id: unknown; name: string; avatarUrl?: string | null };
}>;

const notFound = (res: Response) => res.status(404).render("error", {
  title: "찾을 수 없습니다", statusCode: 404,
  message: "작업 또는 프로젝트가 없거나 접근할 수 없습니다.",
});

const invalidForm = (res: Response, message: string) =>
  res.status(400).render("error", {
    title: "입력 내용을 확인해주세요", statusCode: 400, message,
  });

function readTitle(value: unknown) {
  if (typeof value !== "string") return null;
  const title = value.trim();
  return title && title.length <= 100 ? title : null;
}

// datetime-local 입력과 화면 표시 모두 한국 시간을 사용합니다.
function readDeadline(value: unknown) {
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const local = new Date(value + ":00Z");
  if (!Number.isFinite(local.getTime()) ||
      local.toISOString().slice(0, 16) !== value) return null;
  return new Date(value + ":00+09:00");
}

export async function getTasks(req: TaskRequest, res: TaskResponse) {
  const projectId = res.locals.project._id;
  const tasks = await Task.find({ project_id: projectId })
    .select("title deadline complete_date is_done assignee_id").lean();
  const people = await projectPeople(res.locals.project, res.locals.currentUser);
  return res.render("projects/tasks", {
    title: "작업 목록", project_id: projectId,
    tasks: tasks.map(task => ({ ...task,
      assigneeName: people.find(person => person.id === String(task.assignee_id))?.name || "미지정" })),
    notice: req.query.deleted === "1" ? "작업을 삭제했습니다." : "",
  });
}

export async function createTaskPage(req: TaskRequest, res: TaskResponse) {
  return res.render("tasks/create", {
    title: "작업 생성", project_id: req.params.id,
    people: await projectPeople(res.locals.project, res.locals.currentUser),
  });
}

export async function createTask(req: TaskRequest, res: TaskResponse) {
  const title = readTitle(req.body?.title);
  const deadline = readDeadline(req.body?.deadline);
  const assignee = readAssignee(req.body?.assignee_id, res.locals.project);
  if (!title || !deadline || assignee === false) {
    return invalidForm(res, "작업명(최대 100자)과 마감 일시를 확인해주세요.");
  }

  const projectId = res.locals.project._id;
  // 프로젝트 삭제와 생성이 경합해도 부모 없는 작업이 남지 않게 합니다.
  const created = await Project.db.transaction(async (session) => {
    const project = await lockProject(projectId, req.session.userId!, session);
    if (!project || (assignee && !projectMemberIds(project).includes(assignee))) return false;
    await Task.create([{ project_id: projectId, title, deadline,
      assignee_id: assignee ? new mongoose.Types.ObjectId(assignee) : null,
      created_by: new mongoose.Types.ObjectId(req.session.userId!),
      updated_by: new mongoose.Types.ObjectId(req.session.userId!) }], { session });
    return true;
  });
  if (!created) return notFound(res);
  notifyProject(projectId);
  return res.redirect(303, `/project/${projectId}/tasks`);
}

export async function getTask(req: TaskRequest, res: TaskResponse) {
  const task = res.locals.task;
  const people = await projectPeople(res.locals.project, res.locals.currentUser);
  return res.render("tasks/task", { title: task.title, task, notice: "",
    assigneeName: people.find(person => person.id === String(task.assignee_id))?.name || "미지정" });
}

export async function getTaskPhoto(req: TaskRequest, res: TaskResponse) {
  const task = await Task.findOne({
    _id: req.params.id, project_id: res.locals.project._id,
  }).select("+photo.data");
  if (!task) return notFound(res);
  return sendTaskPhoto(res, task.photo, task.photo_url);
}

export async function getCompletePage(req: TaskRequest, res: TaskResponse) {
  const task = res.locals.task;
  const repo = projectRepository(res.locals.project);
  const selected = req.query.branch;
  if (selected !== undefined && typeof selected !== "string") {
    return invalidForm(res, "브랜치를 확인해주세요.");
  }

  let branches: Awaited<ReturnType<typeof getBranches>> = [];
  let commits: Awaited<ReturnType<typeof getCommits>> = [];
  let branch = "";
  let githubError = "";
  res.vary("X-Requested-With");
  if (repo && req.session.githubAccessToken) {
    try {
      branches = await getBranches(req, repo);
      branch = selected ?? branches[0]?.name ?? "";
      if (branch && !branches.some((item) => item.name === branch)) {
        return invalidForm(res, "저장소의 브랜치를 선택해주세요.");
      }
      if (branch) commits = await getCommits(req, repo, branch);
    } catch (error) {
      if (!(error instanceof GitHubApiError)) throw error;
      if (req.xhr) return res.sendStatus(error.status);
      githubError = error.message;
    }
  }
  const options = { task, branch, commits, githubError };
  if (req.xhr) return res.render("partials/task_commit_options", options);
  return res.render("tasks/form", {
    ...options, title: "작업 수정", branches,
    people: await projectPeople(res.locals.project, res.locals.currentUser),
    deadline: new Date(task.deadline.getTime() + 9 * 3600_000)
      .toISOString().slice(0, 16),
  });
}

function readSelection(value: unknown): string[] | null {
  if (value === undefined) return [];
  const items = Array.isArray(value) ? value : [value];
  if (items.length > 100 || !items.every((item) =>
    typeof item === "string")) return null;
  return [...new Set<string>(items)];
}

function readAssignee(value: unknown, project: { owner_id: unknown; members?: unknown[] }) {
  if (value === undefined || value === "" || value === null) return null;
  return typeof value === "string" && mongoose.isObjectIdOrHexString(value)
    && projectMemberIds(project).includes(value) ? value : false;
}

export async function editTask(req: TaskRequest, res: TaskResponse) {
  const task = res.locals.task;
  const body = req.body ?? {};
  const title = body.title === undefined ? task.title : readTitle(body.title);
  const deadline = body.deadline === undefined
    ? task.deadline : readDeadline(body.deadline);
  const status = body.status === undefined
    ? (task.is_done ? "done" : "pending") : body.status;
  const memo = body.memo ?? task.memo ?? "";
  const assignee = body.assignee_id === undefined ? task.assignee_id ?? null
    : readAssignee(body.assignee_id, res.locals.project);
  if (!title || !deadline || !["pending", "done"].includes(status) ||
      typeof memo !== "string" || memo.length > 500 || assignee === false) {
    return invalidForm(res, "작업명, 마감 일시, 상태, 메모(최대 500자)를 확인해주세요.");
  }

  const version = task.__v ?? 0;
  const conflict = () => res.status(409).render("error", {
    title: "작업이 변경되었습니다", statusCode: 409,
    message: "작업을 다시 열고 최신 내용에서 수정해주세요.",
  });
  if (body.version !== undefined && body.version !== String(version)) {
    return conflict();
  }

  const storedCommits = task.commits ?? [];
  const selected = readSelection(body.commits);
  const kept = readSelection(body.keptCommits);
  if (!selected || !kept || !selected.every((sha) => /^[a-f0-9]{40}$/.test(sha)) ||
      !kept.every((index) => /^(0|[1-9]\d*)$/.test(index) &&
        Number(index) < storedCommits.length)) {
    return invalidForm(res, "선택한 커밋을 확인해주세요.");
  }
  const commits = body.editCommits === "1"
    ? kept.map((index) => storedCommits[Number(index)]!) : [...storedCommits];
  if (selected.length) {
    const repo = projectRepository(res.locals.project);
    if (!repo || !req.session.githubAccessToken ||
        typeof body.branch !== "string" || !body.branch ||
        body.branch.length > 255) {
      return invalidForm(res, "연결된 저장소와 브랜치를 확인해주세요.");
    }
    const branches = await getBranches(req, repo);
    if (!branches.some((item) => item.name === body.branch)) {
      return invalidForm(res, "저장소의 브랜치를 선택해주세요.");
    }
    const available = await getCommits(req, repo, body.branch);
    for (const sha of selected) {
      const commit = available.find((item) => item.sha === sha);
      if (!commit) return invalidForm(res, "브랜치의 커밋을 다시 선택해주세요.");
      if (!commits.some((item) => item.startsWith(sha + ": "))) {
        commits.push(`${sha}: ${commit.commit.message.slice(0, 300)}`);
      }
    }
  }
  if (commits.length > 100) return invalidForm(res, "커밋은 최대 100개까지 선택해주세요.");

  const done = status === "done";
  const photo = req.file ? readUploadedPhoto(req.file) : undefined;
  const updated = await Project.db.transaction(async session => {
    const project = await lockProject(res.locals.project._id, req.session.userId!, session);
    if (!project || (assignee && !projectMemberIds(project).includes(String(assignee)))) return null;
    return Task.findOneAndUpdate({
      _id: task._id, project_id: res.locals.project._id,
      __v: version === 0 ? { $in: [0, null] } : version,
    }, {
      $set: { title, deadline, memo, is_done: done, commits, assignee_id: assignee, updated_by: req.session.userId,
        ...(done ? { complete_date: task.complete_date ?? new Date() } : {}),
        ...(photo ? { photo } : {}),
      },
      $unset: { ...(!done ? { complete_date: 1 } : {}),
        ...(photo ? { photo_url: 1 } : {}),
      },
      $inc: { __v: 1 },
    }, { runValidators: true, session });
  });
  if (!updated) return conflict();
  notifyProject(res.locals.project._id);
  return res.redirect(303, `/task/${task._id}`);
}

export async function deleteTask(req: TaskRequest, res: TaskResponse) {
  const projectId = res.locals.project._id;
  const task = await Project.db.transaction(async session => {
    if (!await lockProject(projectId, req.session.userId!, session)) return null;
    return Task.findOneAndDelete({ _id: req.params.id, project_id: projectId }, { session });
  });
  if (!task) return notFound(res);
  notifyProject(projectId);
  return res.redirect(303, `/project/${projectId}/tasks?deleted=1`);
}
