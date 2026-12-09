import type { Request, Response } from "express";
import mongoose from "mongoose";
import Project, { projectRepository, repositoryFromUrl } from "../models/project_model.js";
import Task from "../models/task_model.js";
import Scrum from "../models/scrum_model.js";
import { isProjectOwner, projectAccessFilter, projectPeople } from "../module/project_access.js";
import { notifyProject } from "../module/project_events.js";
import { projectFieldInputs, projectFieldLimits, projectFieldTypes, readProjectFields } from "../module/project_fields.js";
import type { ProjectField } from "../module/project_fields.js";
import {
  getCommits, getRepositories, GitHubApiError, isGitHubRepository,
} from "../module/github_module.js";

function readProjectForm(body: Record<string, unknown>, currentRepo = "", currentFields: readonly ProjectField[] = []) {
  const input = body.git_repo;
  const url = body.git_repo_url;
  const custom = readProjectFields(body, currentFields);
  const values = {
    title: typeof body.title === "string" ? body.title.trim() : "",
    description: typeof body.description === "string" ? body.description.trim() : "",
    git_repo: typeof input === "string" ? input.trim() : currentRepo,
    git_repo_url: typeof url === "string" ? url.trim() : "",
    custom_fields: custom.values,
  };
  const errors: Record<string, string> = {};
  if (custom.error) errors.custom_fields = custom.error;
  if (typeof body.title !== "string" || !values.title || values.title.length > 100) {
    errors.title = "프로젝트명은 1자 이상 100자 이하로 입력해주세요.";
  }
  if ((body.description !== undefined && typeof body.description !== "string")
      || values.description.length > 2000) {
    errors.description = "프로젝트 설명은 2000자 이하의 글로 입력해주세요.";
  }
  if ((input !== undefined && typeof input !== "string")
      || (values.git_repo && !isGitHubRepository(values.git_repo))) {
    errors.git_repo = "GitHub 저장소는 사용자/저장소 형식으로 선택해주세요.";
  }

  const manualRepo = repositoryFromUrl(values.git_repo_url);
  if ((url !== undefined && typeof url !== "string")
      || values.git_repo_url.length > 300 || (values.git_repo_url && !manualRepo)) {
    errors.git_repo_url = "GitHub 저장소 주소는 https://github.com/사용자/저장소 형식으로 입력해주세요.";
  }
  // URL 필드만 보내는 기존 폼은 빈 값으로도 연결을 해제할 수 있다.
  const repo = values.git_repo_url || (url !== undefined && input === undefined)
    ? manualRepo : values.git_repo;
  return {
    values, errors,
    fields: { title: values.title, description: values.description, git_repo: repo, custom_fields: custom.fields },
  };
}

const projectNotFound = (res: Response) => res.status(404).render("error", {
  title: "프로젝트를 찾을 수 없습니다",
  statusCode: 404,
  message: "프로젝트가 없거나 접근할 수 없습니다.",
});

function ownerFilter(req: Request) {
  const id = req.params.id;
  return typeof id === "string" && mongoose.isObjectIdOrHexString(id)
    ? { _id: id, owner_id: req.session.userId! }
    : null;
}

async function findOwnedProject(req: Request) {
  const filter = ownerFilter(req);
  return filter ? Project.findOne(filter).lean() : null;
}

async function findAccessibleProject(req: Request) {
  const id = req.params.id;
  return typeof id === "string" && mongoose.isObjectIdOrHexString(id)
    ? Project.findOne(projectAccessFilter(req.session.userId!, id)).lean() : null;
}

type ProjectRecord = NonNullable<Awaited<ReturnType<typeof findOwnedProject>>>;

async function renderForm(
  req: Request, res: Response, project: ProjectRecord | null,
  values: ReturnType<typeof readProjectForm>["values"], errors: Record<string, string> = {},
) {
  let repos: Awaited<ReturnType<typeof getRepositories>> = [];
  let repoNotice = "";
  try {
    repos = await getRepositories(req);
  } catch (err) {
    if (!(err instanceof GitHubApiError)) throw err;
    repoNotice = "GitHub 저장소 목록을 불러오지 못했습니다.";
  }
  const error = Object.keys(errors).length > 0;
  return res.status(error ? 400 : 200).render("projects/form", {
    title: project ? "프로젝트 수정" : "새 프로젝트",
    mode: project ? "edit" : "create",
    project, values, errors, error, repos, repoNotice, fieldTypes: projectFieldTypes, fieldLimits: projectFieldLimits,
  });
}

export async function getProjects(req: Request, res: Response) {
  const projects = await Project.find(projectAccessFilter(req.session.userId!))
    .sort({ created_at: -1 }).lean();
  const search = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
  const sort = req.query.sort === "oldest" || req.query.sort === "title"
    ? req.query.sort : "newest";
  const keyword = search.toLocaleLowerCase("ko-KR");
  const filtered = projects.filter(project =>
    `${project.title}\n${project.description}`.toLocaleLowerCase("ko-KR").includes(keyword));
  if (sort === "oldest") filtered.reverse();
  if (sort === "title") filtered.sort((a, b) => a.title.localeCompare(b.title, "ko-KR"));

  const pageSize = 9;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const requested = typeof req.query.page === "string" && /^\d+$/.test(req.query.page)
    ? Number(req.query.page) : 1;
  const page = Math.min(totalPages, Math.max(1, requested));
  const pageUrl = (page: number) =>
    `/projects?${new URLSearchParams({ q: search, sort, page: String(page) })}`;
  return res.render("projects/index", {
    title: "내 프로젝트들",
    projects: filtered.slice((page - 1) * pageSize, page * pageSize)
      .map(p => ({ ...p, git_repo: projectRepository(p) })),
    search, sort, page, totalPages, pageUrl,
    totalCount: projects.length, resultCount: filtered.length,
    notice: req.query.deleted === "1" ? "프로젝트를 삭제했습니다." : req.query.left === "1" ? "프로젝트에서 나왔습니다." : "",
  });
}

export function newProject(req: Request, res: Response) {
  return renderForm(req, res, null, { title: "", description: "", git_repo: "", git_repo_url: "", custom_fields: [] });
}

export async function createProject(req: Request, res: Response) {
  const { values, errors, fields } = readProjectForm(req.body ?? {});
  if (Object.keys(errors).length) return renderForm(req, res, null, values, errors);
  const project = await Project.create({ ...fields, owner_id: req.session.userId! });
  return res.redirect(303, `/project/${project._id}?created=1`);
}

export async function getProject(req: Request, res: Response) {
  const project = await findAccessibleProject(req);
  if (!project) return projectNotFound(res);

  const tasks = await Task.find({ project_id: project._id })
    .select("title deadline is_done complete_date assignee_id").sort({ deadline: 1 }).lean();
  const people = await projectPeople(project, res.locals.currentUser);
  const notice = req.query.created === "1" ? "프로젝트를 만들었습니다."
    : req.query.updated === "1" ? "프로젝트를 수정했습니다." : req.query.joined === "1" ? "프로젝트에 참여했습니다." : "";
  return res.render("projects/show", {
    title: project.title, project: { ...project, git_repo: projectRepository(project) },
    tasks: tasks.map(task => ({ ...task,
      assigneeName: people.find(person => person.id === String(task.assignee_id))?.name || "미지정" })),
    people, isOwner: isProjectOwner(project, req.session.userId), notice,
  });
}

export async function editProject(req: Request, res: Response) {
  const project = await findOwnedProject(req);
  if (!project) return projectNotFound(res);
  return renderForm(req, res, project, {
    ...project, git_repo: projectRepository(project), git_repo_url: "", custom_fields: projectFieldInputs(project.custom_fields || []),
  });
}

export async function updateProject(req: Request, res: Response) {
  const project = await findOwnedProject(req);
  if (!project) return projectNotFound(res);

  const { values, errors, fields } = readProjectForm(req.body ?? {}, projectRepository(project), project.custom_fields || []);
  if (Object.keys(errors).length) return renderForm(req, res, project, values, errors);
  const changes: Partial<typeof fields> = { ...fields };
  if (!["custom_fields", "custom_fields_present", "custom_label", "custom_type", "custom_value"]
    .some(key => Object.hasOwn(req.body ?? {}, key))) delete changes.custom_fields;
  const updated = await Project.findOneAndUpdate(
    { _id: project._id, owner_id: req.session.userId! },
    { $set: changes, $unset: { git_repo_url: 1 } },
    { runValidators: true },
  );
  if (!updated) return projectNotFound(res);
  notifyProject(project._id);
  return res.redirect(303, `/project/${project._id}?updated=1`);
}

export async function deleteProject(req: Request, res: Response) {
  const filter = ownerFilter(req);
  if (!filter) return projectNotFound(res);

  const removed = await Project.db.transaction(async session => {
    const project = await Project.findOneAndDelete(filter, { session });
    if (!project) return false;
    await Task.deleteMany({ project_id: project._id }, { session });
    await Scrum.deleteMany({ project_id: project._id }, { session });
    return true;
  });
  if (!removed) return projectNotFound(res);
  notifyProject(req.params.id);
  return res.redirect(303, "/projects?deleted=1");
}

export async function getProjectCommits(req: Request, res: Response) {
  const project = await findAccessibleProject(req);
  if (!project) return res.sendStatus(404);
  const branch = req.query.branch;
  if (typeof branch !== "string" || !branch.trim() || branch.length > 255) {
    return res.status(400).json({ error: "브랜치를 확인해주세요." });
  }
  try {
    return res.json(await getCommits(req, projectRepository(project), branch));
  } catch (err) {
    if (!(err instanceof GitHubApiError)) throw err;
    return res.status(err.status).json({ error: err.message });
  }
}
