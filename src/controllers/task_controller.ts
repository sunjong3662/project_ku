import type { Request, Response } from "express";
import type { Request, Response } from "express";
import mongoose from "mongoose";

import Task, { taskCompletion } from "../models/task_model.js";
import Project, { maxProjectWeeks, projectRepository } from "../models/project_model.js";

import { currentProjectWeek, weekDeadline } from "../module/project_weeks.js";
import { getBranches, getCommits, GitHubApiError } from "../module/github_module.js";
import { lockProject, projectMemberIds, projectPeople } from "../module/project_access.js";
import { otherTaskCommitShas, savedCommitSha, taskCommitStart } from "../module/task_commits.js";

import { 
  hasTaskPhoto, 
  readUploadedAttachment, 
  readUploadedPhoto, 
  sendTaskAttachment, 
  sendTaskPhoto 
} from "../middlewares/upload_middleware.js";

type TaskRequest = Request<{ id: string }>;
type TaskResponse = Response<
  unknown,
  {
    project: InstanceType<typeof Project>;
    task: InstanceType<typeof Task>;
    currentUser: {
      _id: unknown;
      name: string;
      avatarUrl?: string | null;
      github_has_repo_scope?: boolean | null;
    };
  }
>;

export const lastWeeklyTaskMessage =
  "이 주차에는 작업이 하나만 남아 삭제할 수 없습니다. 작업 내용은 수정할 수 있습니다.";

class LastWeeklyTask extends Error {}
class TaskEditConflict extends Error {}

const notFound = (res: Response) =>
  res.status(404).render("error", {
    title: "찾을 수 없습니다",
    statusCode: 404,
    message: "작업 또는 프로젝트가 없거나 접근할 수 없습니다.",
  });
const notFound = (res: Response) =>
  res.status(404).render("error", {
    title: "찾을 수 없습니다",
    statusCode: 404,
    message: "작업 또는 프로젝트가 없거나 접근할 수 없습니다.",
  });

const invalidForm = (res: Response, message: string) =>
  res.status(400).render("error", {
    title: "입력 내용을 확인해주세요",
    statusCode: 400,
    message,
    title: "입력 내용을 확인해주세요",
    statusCode: 400,
    message,
  });

function readTitle(value: unknown) {
  if (typeof value !== "string") return null;
  const title = value.trim();
  return title && title.length <= 100 ? title : null;
}

/**
 * @route GET /project/:id/tasks
 * @description List project tasks by week.
 */
export async function getTasks(req: TaskRequest, res: TaskResponse) {
  const projectId = res.locals.project._id;
  const tasks = await Task.find({ project_id: projectId })
    .select(
      "title deadline complete_date completion_deadline is_done scrum_week assignee_id",
    )
    .sort({
      scrum_week: 1,
      deadline: 1,
      _id: 1,
    })
    .lean();

  const people = await projectPeople(
    res.locals.project,
    res.locals.currentUser,
  );

  const assignedTasks = tasks.map((task) => ({
    ...task,
    assigneeName:
      people.find((person) => person.id === String(task.assignee_id))?.name ||
      "미지정",
  }));

  const taskGroups = Map.groupBy(
    assignedTasks,
    (task) => task.scrum_week ?? null,
  );

  const unassigned = taskGroups.get(null);

  if (unassigned) {
    taskGroups.delete(null);
    taskGroups.set(null, unassigned);
  }

  return res.render("projects/tasks", {
    title: "전체 작업",
    project_id: projectId,
    tasks: assignedTasks,
    people,
    tasks: assignedTasks,
    people,
    taskGroups,
    taskCompletion,
    notice: req.query.deleted === "1" ? "작업을 삭제했습니다." : "",
  });
}

function projectCreatedAt(project: InstanceType<typeof Project>) {
  if (project.created_at) return project.created_at;
  return new mongoose.Types.ObjectId(project._id).getTimestamp();
}

function readTaskWeek(value: unknown, totalWeeks: number) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  if (!/^\d+$/.test(String(value))) return null;

  const week = Number(value);
  return week >= 1 && week <= totalWeeks ? week : null;
}

async function renderTaskForm(
  res: TaskResponse,
  task: InstanceType<typeof Task> | null,
  selectedWeek: number | null,
) {
  const { project, currentUser } = res.locals;
  return res.render("tasks/form", {
    title: task ? "작업 수정" : "작업 생성",
    task,
    selectedWeek,
    totalWeeks: project.total_weeks ?? maxProjectWeeks,
    people: await projectPeople(project, currentUser),
  });
}

/**
 * @route GET /project/:id/task
 * @description Show the task creation form.
 */
export function createTaskPage(req: TaskRequest, res: TaskResponse) {
  const project = res.locals.project;
  const totalWeeks = project.total_weeks ?? maxProjectWeeks;
  const currentWeek = currentProjectWeek(projectCreatedAt(project), new Date());
  const selectedWeek = req.query.week === undefined
    ? Math.min(currentWeek, totalWeeks)
    : readTaskWeek(req.query.week, totalWeeks);

  if (selectedWeek === null) {
    return invalidForm(res, `작업 주차를 1~${totalWeeks}주차에서 선택해주세요.`);
  }

  return renderTaskForm(res, null, selectedWeek);
}

/**
 * @route POST /project/:id/task
 * @description Add a task to the selected week.
 */
export async function createTask(req: TaskRequest, res: TaskResponse) {
  const title = readTitle(req.body?.title);
  const totalWeeks = res.locals.project.total_weeks ?? maxProjectWeeks;
  const week = readTaskWeek(req.body?.scrum_week, totalWeeks);
  const assignee = readAssignee(req.body?.assignee_id, res.locals.project);

  if (!title || assignee === false) {
    return invalidForm(res, "작업명(최대 100자)과 담당자를 확인해주세요.");
  }

  if (week === null) {
    return invalidForm(res, `작업 주차를 1~${totalWeeks}주차에서 선택해주세요.`);
  }

  const projectId = res.locals.project._id;
  const created = await Project.db.transaction(async (session) => {
    const project = await lockProject(projectId, req.session.userId!, session);
    if (
      !project ||
      week > (project.total_weeks ?? maxProjectWeeks) ||
      (assignee && !projectMemberIds(project).includes(assignee))
    ) {
      return false;
    }

    await Task.create(
      [
        {
          project_id: projectId,
          title,
          scrum_week: week,
          deadline: weekDeadline(projectCreatedAt(project), week),
          assignee_id: assignee ? new mongoose.Types.ObjectId(assignee) : null,
          created_by: new mongoose.Types.ObjectId(req.session.userId!),
          updated_by: new mongoose.Types.ObjectId(req.session.userId!),
        },
      ],
      { session },
    );

    return true;
  });

  if (!created) return notFound(res);
  notifyProject(projectId);
  return res.redirect(303, `/project/${projectId}/tasks`);
}

async function canLeaveTaskWeek(
  task: Pick<InstanceType<typeof Task>, "_id" | "project_id" | "scrum_week">,
  session?: mongoose.ClientSession,
) {
  if (task.scrum_week == null) return true;

  const sibling = await Task.exists({
    project_id: task.project_id,
    scrum_week: task.scrum_week,
    _id: { $ne: task._id },
  }).session(session ?? null);

  return Boolean(sibling);
}

export function savedCommitLabel(commit: string) {
  const sha = savedCommitSha(commit);
  return sha ? commit.substring(0, 7) + commit.substring(sha.length) : commit;
}

/**
 * @route GET /task/:id
 * @description Show task details.
 */
export async function getTask(req: TaskRequest, res: TaskResponse) {
  const task = res.locals.task;
  const completion = taskCompletion(task);
  const canDelete = await canLeaveTaskWeek(task);
  const people = await projectPeople(
    res.locals.project,
    res.locals.currentUser,
  );

  return res.render("tasks/task", {
    title: task.title,
    task,
    people,
    assigneeName:
      people.find((person) => person.id === String(task.assignee_id))?.name ||
      "미지정",
    savedCommitLabel,
    hasPhoto: hasTaskPhoto(task.photo),
    completedLate: completion?.late ?? false,
    completionDeadline: completion?.deadline ?? null,
    notice: "",
    deleteRestriction: canDelete ? "" : lastWeeklyTaskMessage,
  });
}

/**
 * @route GET /task/:id/photo
 * @description Serve the task screenshot.
 */
export async function getTaskPhoto(req: TaskRequest, res: TaskResponse) {
  const task = await Task.findOne({
    _id: req.params.id,
    project_id: res.locals.project._id,
    _id: req.params.id,
    project_id: res.locals.project._id,
  }).select("+photo.data");

  if (!task) return notFound(res);
  return sendTaskPhoto(res, task.photo);
}

/**
 * @route GET /task/:id/attachment
 * @description Download the task attachment.
 */
export async function getTaskAttachment(req: TaskRequest, res: TaskResponse) {
  const task = await Task.findOne({
    _id: req.params.id,
    project_id: res.locals.project._id,
  }).select("+attachment.data");

  if (!task) return notFound(res);
  return sendTaskAttachment(res, task.attachment);
}

function unusedCommitsFirst(a: { used: boolean }, b: { used: boolean }) {
  return Number(a.used) - Number(b.used);
}

/**
 * @route GET /task/:id/edit
 * @description Show the task edit form.
 */
export function getEditPage(req: TaskRequest, res: TaskResponse) {
  const task = res.locals.task;
  return renderTaskForm(res, task, task.scrum_week ?? null);
}

/**
 * @route GET /task/:id/complete
 * @description Show the completion form or its commit options.
 */
export function getCompletePage(req: TaskRequest, res: TaskResponse) {
  return renderCompletionPage(req, res);
}

async function renderCompletionPage(
  req: TaskRequest,
  res: TaskResponse,
  confirmation?: {
    memo: string;
    removeAttachment: boolean;
  },
) {
  const task = res.locals.task;
  const optionsOnly = req.xhr && !confirmation;
  const repo = projectRepository(res.locals.project);
  const filters = confirmation ? req.body : req.query;
  const selected = filters.branch;
  const commitRange = filters.commitRange ?? "task";

  if (commitRange !== "task" && commitRange !== "all") {
    return invalidForm(res, "커밋 조회 기간을 확인해주세요.");
  }

  const commitStart = taskCommitStart(task, res.locals.project);
  if (selected !== undefined && typeof selected !== "string") {
    return invalidForm(res, "브랜치를 확인해주세요.");
  }

  let branches: Awaited<ReturnType<typeof getBranches>> = [];
  let commits: Awaited<ReturnType<typeof getCommits>> = [];
  let branch = "";
  let githubError = "";
  res.vary("X-Requested-With");
  if (repo && res.locals.currentUser.github_has_repo_scope != null) {
    try {
      branches = await getBranches(req, repo);
      branch = selected ?? branches[0]?.name ?? "";
      if (branch && !branches.some((item) => item.name === branch)) {
        return invalidForm(res, "저장소의 브랜치를 선택해주세요.");
      }

      if (branch) {
        const since = commitRange === "task" ? commitStart : undefined;
        commits = await getCommits(req, repo, branch, since);
      }
    } catch (error) {
      if (!(error instanceof GitHubApiError)) throw error;
      if (optionsOnly) return res.sendStatus(error.status);
      githubError = error.message;
    }
  }

  const usedShas =
    commits.length || task.commits?.length
      ? await otherTaskCommitShas(task.project_id, task._id)
      : new Set<string>();

  const stored = task.commits ?? [];
  const savedShas = new Set(stored.map(savedCommitSha));
  const commitOptions = commits
    .filter(({ sha }) => !savedShas.has(sha.toLowerCase()))
    .map(({ sha, commit }) => ({
      sha,
      label: sha.substring(0, 7) + ": " + commit.message,
      used: usedShas.has(sha.toLowerCase()),
    }))
    .sort(unusedCommitsFirst);

  const options = {
    branch,
    commitOptions,
    githubError,
    commitRange,
    commitStart,
  };

  if (optionsOnly) return res.render("partials/task_commit_options", options);
  const savedCommits = stored
    .map((commit, index) => ({
      index,
      label: savedCommitLabel(commit),
      used: usedShas.has(savedCommitSha(commit) ?? ""),
    }))
    .sort(unusedCommitsFirst);

  const people = await projectPeople(
    res.locals.project,
    res.locals.currentUser,
  );

  const assigneeName = people.find(
    (person) => person.id === String(task.assignee_id),
  )?.name || "미지정";

  return res.render("tasks/complete", {
    ...options,
    title: task.is_done ? "완료 수정" : "작업 완료",
    branches,
    task,
    formMemo: confirmation?.memo ?? task.memo ?? "",
    memoConfirmation: Boolean(confirmation),
    removeAttachment: confirmation?.removeAttachment ?? false,
    savedCommits,
    hasSavedPhoto: hasTaskPhoto(task.photo),
    completedLate: taskCompletion(task)?.late ?? false,
    assigneeName,
  });
}

function readSelection(value: unknown): string[] | null {
  if (value === undefined) return [];
  const items = Array.isArray(value) ? value : [value];
  if (items.length > 100 || !items.every((item) => typeof item === "string"))
    return null;

  return [...new Set<string>(items)];
}

function readAssignee(value: unknown, project: { owner_id: unknown; members?: unknown[] }) {
  if (value === undefined || value === "" || value === null) return null;
  return typeof value === "string" &&
    mongoose.isObjectIdOrHexString(value) &&
    projectMemberIds(project).includes(value)
    ? value
    : false;
}

function readAssignee(
  value: unknown,
  project: {
    owner_id: unknown;
    members?: unknown[];
  },
) {
  if (value === undefined || value === "" || value === null) return null;
  return typeof value === "string" &&
    mongoose.isObjectIdOrHexString(value) &&
    projectMemberIds(project).includes(value)
    ? value
    : false;
}

const changedMessage = "작업을 다시 열고 최신 내용에서 수정해주세요.";

function conflict(res: Response, message = changedMessage) {
  return res.status(409).render("error", {
    title: "작업이 변경되었습니다",
    statusCode: 409,
    message,
  });
}

function acceptsTaskForm(
  req: TaskRequest,
  res: TaskResponse,
  fields: string[],
  acceptsFiles = false,
) {
  const body = req.body ?? {};
  const allowed = ["_csrf", "version", ...fields];
  const unknownField = Object.keys(body).some((key) => !allowed.includes(key));
  const hasFiles = Object.keys(req.files ?? {}).length > 0;
  if (unknownField || (!acceptsFiles && hasFiles)) {
    invalidForm(res, "이 화면에서 변경할 수 없는 작업 항목이 포함되어 있습니다.");
    return false;
  }

  const version = res.locals.task.__v ?? 0;
  if (body.version !== undefined && body.version !== String(version)) {
    conflict(res);
    return false;
  }

  return true;
}

type TaskChange = {
  set: Record<string, unknown>;
  unset?: Record<string, 1>;
  assignee?: string | null;
  week?: number;
  addedShas?: string[];
  fromDone?: boolean;
};

async function persistTaskChange(
  req: TaskRequest,
  res: TaskResponse,
  change: TaskChange,
) {
  const task = res.locals.task;
  const version = task.__v ?? 0;
  const userId = req.session.userId!;
  const filter = {
    _id: task._id,
    project_id: task.project_id,
    __v: version === 0 ? { $in: [0, null] } : version,
    ...(change.fromDone === true && { is_done: true }),
    ...(change.fromDone === false && { is_done: { $ne: true } }),
  };

  try {
    await Project.db.transaction(async (session) => {
      const project = await lockProject(task.project_id, userId, session);
      if (!project) throw new TaskEditConflict(changedMessage);
      if (
        change.assignee && !projectMemberIds(project).includes(change.assignee)
      ) {
        throw new TaskEditConflict(changedMessage);
      }

      const fields: Record<string, unknown> = {
        ...change.set,
        updated_by: userId,
      };

      if (change.week !== undefined) {
        if (change.week > (project.total_weeks ?? maxProjectWeeks)) {
          throw new TaskEditConflict(changedMessage);
        }

        if (!(await canLeaveTaskWeek(task, session))) {
          throw new TaskEditConflict(
            "이 주차의 마지막 작업입니다. 작업을 하나 더 추가한 뒤 주차를 변경해주세요.",
          );
        }

        fields.scrum_week = change.week;
        fields.deadline = weekDeadline(projectCreatedAt(project), change.week);
        if (task.is_done && !task.completion_deadline) {
          fields.completion_deadline = task.deadline;
        }
      }

      if (change.addedShas?.length) {
        const used = await otherTaskCommitShas(
          task.project_id,
          task._id,
          session,
        );

        if (change.addedShas.some((sha) => used.has(sha))) {
          throw new TaskEditConflict(
            "다른 작업에 연결된 커밋입니다. 목록을 다시 확인해주세요.",
          );
        }
      }

      const updated = await Task.findOneAndUpdate(
        filter,
        {
          $set: fields,
          ...(change.unset && { $unset: change.unset }),
          $inc: { __v: 1 },
        },
        {
          runValidators: true,
          session,
        },
      );

      if (!updated) throw new TaskEditConflict(changedMessage);
    });
  } catch (error) {
    if (error instanceof TaskEditConflict) return conflict(res, error.message);
    throw error;
  }

  return res.redirect(303, `/task/${task._id}`);
}

/**
 * @route PUT /task/:id
 * @description Update the task title, assignee, or project week.
 */
export function editTask(req: TaskRequest, res: TaskResponse) {
  if (!acceptsTaskForm(req, res, ["title", "assignee_id", "scrum_week"])) {
    return;
  }

  const task = res.locals.task;
  const body = req.body ?? {};
  const change: TaskChange = { set: {} };

  if (Object.hasOwn(body, "title")) {
    const title = readTitle(body.title);
    if (!title) return invalidForm(res, "작업명을 100자 이내로 입력해주세요.");
    change.set.title = title;
  }

  if (Object.hasOwn(body, "assignee_id")) {
    const assignee = readAssignee(body.assignee_id, res.locals.project);
    if (assignee === false) return invalidForm(res, "담당자를 확인해주세요.");
    change.set.assignee_id = assignee;
    change.assignee = assignee;
  }

  const keepUnassigned = body.scrum_week === "" && task.scrum_week == null;
  if (Object.hasOwn(body, "scrum_week") && !keepUnassigned) {
    const totalWeeks = res.locals.project.total_weeks ?? maxProjectWeeks;
    const week = readTaskWeek(body.scrum_week, totalWeeks);
    if (week === null) {
      return invalidForm(res, `작업 주차를 1~${totalWeeks}주차에서 선택해주세요.`);
    }

    if (week !== task.scrum_week) change.week = week;
  }

  return persistTaskChange(req, res, change);
}

/**
 * @route POST /task/:id/complete
 * @description Complete a task or confirm a memo-only update.
 */
export function completeTask(req: TaskRequest, res: TaskResponse) {
  return storeEvidence(req, res, true);
}

/**
 * @route PUT /task/:id/complete
 * @description Update evidence for a completed task.
 */
export function saveTaskEvidence(req: TaskRequest, res: TaskResponse) {
  return storeEvidence(req, res, false);
}

async function storeEvidence(
  req: TaskRequest,
  res: TaskResponse,
  completing: boolean,
) {
  const body = req.body ?? {};
  const confirmingMemo = completing && body.confirmMemoOnly !== undefined;
  const evidenceFields = [
    "commits", "keptCommits", "editCommits", "branch", "commitRange",
    "removePhoto",
  ];

  const fields = [
    "memo",
    "removeAttachment",
    ...(confirmingMemo ? ["confirmMemoOnly"] : evidenceFields),
    ...(!completing ? ["confirmReopen"] : []),
  ];

  if (!acceptsTaskForm(req, res, fields, !confirmingMemo)) return;
  const task = res.locals.task;
  if (completing && task.is_done) return conflict(res, "이미 완료한 작업입니다.");
  if (!completing && !task.is_done) {
    return conflict(res, "완료된 작업의 자료만 수정할 수 있습니다.");
  }

  if (confirmingMemo && body.confirmMemoOnly !== "1") {
    return invalidForm(res, "메모 저장 여부를 확인해주세요.");
  }

  if (body.removeAttachment !== undefined && body.removeAttachment !== "1") {
    return invalidForm(res, "첨부 파일 제거 여부를 확인해주세요.");
  }

  if (body.removePhoto !== undefined && body.removePhoto !== "1") {
    return invalidForm(res, "스크린샷 제거 여부를 확인해주세요.");
  }

  const removeAttachment = body.removeAttachment === "1";
  const removePhoto = body.removePhoto === "1";
  const reopening = removePhoto && task.is_done;
  if (reopening && body.confirmReopen !== "1") {
    return invalidForm(res, "스크린샷을 제거하고 미완료로 되돌릴지 확인해주세요.");
  }

  if (!reopening && body.confirmReopen !== undefined) {
    return invalidForm(res, "완료 작업의 스크린샷을 제거할 때만 되돌릴 수 있습니다.");
  }

  const memo = body.memo === undefined ? (task.memo ?? "") : body.memo;
  if (typeof memo !== "string" || memo.length > 500) {
    return invalidForm(res, "메모는 500자 이하로 입력해주세요.");
  }

  const completion = removePhoto ? null : taskCompletion(task, true);
  if (completion?.late && !memo.trim()) {
    return invalidForm(res, "마감 후 완료한 작업에는 메모를 입력해주세요.");
  }

  const storedCommits = task.commits ?? [];
  const selected = readSelection(body.commits);
  const kept = readSelection(body.keptCommits);

  if (
    !selected ||
    !kept ||
    !selected.every((sha) => /^[a-f0-9]{40}$/.test(sha)) ||
    !kept.every(
      (index) =>
        /^(0|[1-9]\d*)$/.test(index) && Number(index) < storedCommits.length,
    )
  ) {
    return invalidForm(res, "선택한 커밋을 확인해주세요.");
  }

  const keptIndexes = new Set(kept.map(Number));
  const commits =
    body.editCommits === "1"
      ? storedCommits.filter((_, index) => keptIndexes.has(index))
      : [...storedCommits];
  const commits =
    body.editCommits === "1"
      ? storedCommits.filter((_, index) => keptIndexes.has(index))
      : [...storedCommits];

  const addedShas = selected.filter(
    (sha) => !storedCommits.some((commit) => savedCommitSha(commit) === sha),
  );
  const addedShas = selected.filter(
    (sha) => !storedCommits.some((commit) => savedCommitSha(commit) === sha),
  );

  if (selected.length) {
    const commitRange = body.commitRange ?? "task";
    if (commitRange !== "task" && commitRange !== "all") {
      return invalidForm(res, "커밋 조회 기간을 확인해주세요.");
    }

    const repo = projectRepository(res.locals.project);
    if (
      !repo ||
      res.locals.currentUser.github_has_repo_scope == null ||
      typeof body.branch !== "string" ||
      !body.branch ||
      body.branch.length > 255
    ) {
      return invalidForm(res, "연결된 저장소와 브랜치를 확인해주세요.");
    }

    const branches = await getBranches(req, repo);
    if (!branches.some((item) => item.name === body.branch)) {
      return invalidForm(res, "저장소의 브랜치를 선택해주세요.");
    }

    const since =
      commitRange === "task"
        ? taskCommitStart(task, res.locals.project)
        : undefined;

    const available = await getCommits(req, repo, body.branch, since);

    for (const sha of selected) {
      const commit = available.find((item) => item.sha === sha);
      if (!commit)
        return invalidForm(res, "브랜치의 커밋을 다시 선택해주세요.");

      if (!commits.some((item) => savedCommitSha(item) === sha)) {
        commits.push(`${sha}: ${commit.commit.message.slice(0, 300)}`);
      }
    }
  }

  if (commits.length > 100)
    return invalidForm(res, "커밋은 최대 100개까지 선택해주세요.");

  const files = Array.isArray(req.files) ? undefined : req.files;
  const photoFile = files?.photo?.[0];
  const attachmentFile = files?.attachment?.[0];
  const photo = photoFile && readUploadedPhoto(photoFile);
  const attachment = attachmentFile && readUploadedAttachment(attachmentFile);

  if (attachment && removeAttachment) {
    return invalidForm(res, "첨부 파일 교체와 제거 중 한 가지를 선택해주세요.");
  }

  if (photo && removePhoto) {
    return invalidForm(res, "스크린샷 교체와 제거 중 한 가지를 선택해주세요.");
  }

  const hasPhoto = Boolean(photo) || hasTaskPhoto(task.photo);

  if (removePhoto && !hasPhoto) {
    return invalidForm(res, "제거할 스크린샷이 없습니다.");
  }

  const hasAttachment = Boolean(attachment) ||
    (!removeAttachment && Boolean(task.attachment?.filename));

  const memoOnly =
    !hasPhoto &&
    !hasAttachment &&
    !storedCommits.length &&
    !commits.length &&
    typeof body.memo === "string" &&
    memo.trim().length > 0;

  if (completing && memoOnly) {
    if (!confirmingMemo) {
      return renderCompletionPage(req, res, {
        memo,
        removeAttachment,
      });
    }

    return persistTaskChange(req, res, {
      set: { memo },
      ...(removeAttachment && { unset: { attachment: 1 } }),
      fromDone: false,
    });
  }

  if (confirmingMemo) {
    return invalidForm(res, "메모만 입력한 미완료 작업에서 사용할 수 있습니다.");
  }

  if (!hasPhoto) {
    return invalidForm(res, "작업을 완료하려면 스크린샷을 첨부해주세요.");
  }

  if (!removePhoto && !commits.length && !hasAttachment) {
    return invalidForm(
      res,
      "스크린샷과 함께 커밋을 선택하거나 파일을 첨부해주세요.",
    );
  }

  const change: TaskChange = {
    set: {},
    fromDone: !completing,
  };

  if (body.memo !== undefined) change.set.memo = memo;
  if (body.editCommits === "1" || selected.length) change.set.commits = commits;
  if (addedShas.length) change.addedShas = addedShas;
  if (photo) change.set.photo = photo;

  if (removePhoto) {
    change.unset = { photo: 1 };

    if (reopening) {
      change.set.is_done = false;
      change.unset.complete_date = 1;
      change.unset.completion_deadline = 1;
    }
  }

  if (attachment) change.set.attachment = attachment;
  if (removeAttachment) {
    change.unset = {
      ...change.unset,
      attachment: 1,
    };
  }

  if (completing && completion) {
    change.set.is_done = true;
    change.set.complete_date = completion.completedAt;
    change.set.completion_deadline = completion.deadline;
  }

  return persistTaskChange(req, res, change);
}

/**
 * @route DELETE /task/:id
 * @description Delete the task.
 */
export async function deleteTask(req: TaskRequest, res: TaskResponse) {
  const task = res.locals.task;
  const projectId = res.locals.project._id;
  const filter = {
    _id: task._id,
    project_id: projectId,
    scrum_week: task.scrum_week ?? null,
  };

  async function deleteFromWeek(session: mongoose.ClientSession) {
    const project = await lockProject(projectId, req.session.userId!, session);

    if (!project) return null;
    if (!(await canLeaveTaskWeek(task, session))) throw new LastWeeklyTask();
    const deleted = await Task.findOneAndDelete(filter, { session });
    if (!deleted) throw new TaskEditConflict(changedMessage);
    return deleted;
  }

  try {
    const deleted = await Project.db.transaction(deleteFromWeek);
    const deleted = await Project.db.transaction(deleteFromWeek);

    if (!deleted) return notFound(res);
  } catch (error) {
    if (error instanceof TaskEditConflict) return conflict(res, error.message);
    if (!(error instanceof LastWeeklyTask)) throw error;
    return res.status(409).render("error", {
      title: "작업을 삭제할 수 없습니다",
      statusCode: 409,
      message: lastWeeklyTaskMessage,
    });
  }

  return res.redirect(303, `/project/${projectId}/tasks?deleted=1`);
}
