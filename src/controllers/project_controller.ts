import type { Request, Response } from "express";
import mongoose from "mongoose";
import Project, { projectRepository, repositoryFromUrl } from "../models/project_model.js";
import Task from "../models/task_model.js";
import {
  getCommits, getRepositories, GitHubApiError, isGitHubRepository,
} from "../module/github_module.js";

function readProjectForm(body: Record<string, unknown>, currentRepo = "") {
  const input = body.git_repo;
  const oldUrl = body.git_repo_url;
  const values = {
    title: typeof body.title === "string" ? body.title.trim() : "",
    description: typeof body.description === "string" ? body.description.trim() : "",
    git_repo: typeof input === "string" ? input.trim() : currentRepo,
  };

  let error = "";
  if (typeof body.title !== "string"
      || (body.description !== undefined && typeof body.description !== "string")
      || (input !== undefined && typeof input !== "string")
      || (oldUrl !== undefined && typeof oldUrl !== "string")) {
    error = "입력 내용을 확인해주세요.";
  } else if (!values.title || values.title.length > 100) {
    error = "프로젝트명은 1자 이상 100자 이하로 입력해주세요.";
  } else if (values.description.length > 2000) {
    error = "프로젝트 설명은 2000자 이하로 입력해주세요.";
  } else if (input === undefined && typeof oldUrl === "string") {
    values.git_repo = repositoryFromUrl(oldUrl.trim());
    if (oldUrl.trim() && !values.git_repo) {
      error = "GitHub 저장소의 HTTPS 주소를 확인해주세요.";
    }
  } else if (values.git_repo && !isGitHubRepository(values.git_repo)) {
    error = "GitHub 저장소는 사용자/저장소 형식으로 입력해주세요.";
  }
  return { values, error };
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

type ProjectRecord = NonNullable<Awaited<ReturnType<typeof findOwnedProject>>>;

async function renderForm(
  req: Request, res: Response, project: ProjectRecord | null,
  values: ReturnType<typeof readProjectForm>["values"], error = "",
) {
  let repos: Awaited<ReturnType<typeof getRepositories>> = [];
  let repoNotice = "";
  try {
    repos = await getRepositories(req);
  } catch (err) {
    if (!(err instanceof GitHubApiError)) throw err;
    repoNotice = "GitHub 저장소 목록을 불러오지 못했습니다.";
  }
  return res.status(error ? 400 : 200).render("projects/form", {
    title: project ? "프로젝트 수정" : "새 프로젝트",
    mode: project ? "edit" : "create",
    project, values, error, repos, repoNotice,
  });
}

export async function getProjects(req: Request, res: Response) {
  const projects = await Project.find({ owner_id: req.session.userId! })
    .sort({ created_at: -1 }).lean();
  return res.render("projects/index", {
    title: "내 프로젝트들",
    projects: projects.map(p => ({ ...p, git_repo: projectRepository(p) })),
    notice: req.query.deleted === "1" ? "프로젝트를 삭제했습니다." : "",
  });
}

export function newProject(req: Request, res: Response) {
  return renderForm(req, res, null, { title: "", description: "", git_repo: "" });
}

export async function createProject(req: Request, res: Response) {
  const { values, error } = readProjectForm(req.body ?? {});
  if (error) return renderForm(req, res, null, values, error);
  const project = await Project.create({ ...values, owner_id: req.session.userId! });
  return res.redirect(303, `/project/${project._id}?created=1`);
}

export async function getProject(req: Request, res: Response) {
  const project = await findOwnedProject(req);
  if (!project) return projectNotFound(res);

  const tasks = await Task.find({ project_id: project._id })
    .select("title deadline is_done complete_date").sort({ deadline: 1 }).lean();
  const notice = req.query.created === "1" ? "프로젝트를 만들었습니다."
    : req.query.updated === "1" ? "프로젝트를 수정했습니다." : "";
  return res.render("projects/show", {
    title: project.title, project: { ...project, git_repo: projectRepository(project) },
    tasks, notice,
  });
}

export async function editProject(req: Request, res: Response) {
  const project = await findOwnedProject(req);
  if (!project) return projectNotFound(res);
  return renderForm(req, res, project, { ...project, git_repo: projectRepository(project) });
}

export async function updateProject(req: Request, res: Response) {
  const project = await findOwnedProject(req);
  if (!project) return projectNotFound(res);

  const { values, error } = readProjectForm(req.body ?? {}, projectRepository(project));
  if (error) return renderForm(req, res, project, values, error);
  const updated = await Project.findOneAndUpdate(
    { _id: project._id, owner_id: req.session.userId! },
    { $set: values, $unset: { git_repo_url: 1 } },
    { runValidators: true },
  );
  if (!updated) return projectNotFound(res);
  return res.redirect(303, `/project/${project._id}?updated=1`);
}

export async function deleteProject(req: Request, res: Response) {
  const filter = ownerFilter(req);
  if (!filter) return projectNotFound(res);

  const removed = await Project.db.transaction(async session => {
    const project = await Project.findOneAndDelete(filter, { session });
    if (!project) return false;
    await Task.deleteMany({ project_id: project._id }, { session });
    return true;
  });
  if (!removed) return projectNotFound(res);
  return res.redirect(303, "/projects?deleted=1");
}

export async function getProjectCommits(req: Request, res: Response) {
  const project = await findOwnedProject(req);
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
