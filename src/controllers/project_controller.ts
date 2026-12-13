import type { Request, Response } from "express";
import mongoose from "mongoose";
import Project, {
  maxProjectWeeks,
  projectRepository,
} from "../models/project_model.js";

import Task, { taskCompletion } from "../models/task_model.js";
import {
  createWeeklyTasks,
  currentProjectWeek,
  parseWeekPlan,
  weekDeadline,
} from "../module/project_weeks.js";
import Scrum from "../models/scrum_model.js";
import { isProjectOwner, projectAccessFilter, projectPeople } from "../module/project_access.js";
import { notifyProject } from "../module/project_events.js";
import {
  projectFieldInputs,
  projectFieldLimits,
  projectFieldTypes,
  readProjectFields,
} from "../module/project_fields.js";
import type { ProjectField } from "../module/project_fields.js";
import {
  isProjectOwner,
  projectAccessFilter,
  projectPeople,
} from "../module/project_access.js";

import {
  projectFieldInputs,
  projectFieldLimits,
  projectFieldRows,
  projectFieldTypes,
  readProjectFields,
} from "../module/project_fields.js";

import type { ProjectField } from "../module/project_fields.js";
import {
  getCommits,
  getRepositories,
  GitHubApiError,
  isGitHubRepository,
} from "../module/github_module.js";

function readProjectForm(
  body: Record<string, unknown>,
  currentRepo = "",
  currentFields: readonly ProjectField[] = [],
) {
function readProjectForm(
  body: Record<string, unknown>,
  currentRepo = "",
  currentFields: readonly ProjectField[] = [],
) {
  const input = body.git_repo;
  const custom = readProjectFields(body, currentFields);
  const values = {
    title: typeof body.title === "string" ? body.title.trim() : "",
    description:
      typeof body.description === "string" ? body.description.trim() : "",
    git_repo: typeof input === "string" ? input.trim() : currentRepo,
    custom_fields: custom.values,
  };

  const errors: Record<string, string> = {};

  if (custom.error) errors.custom_fields = custom.error;
  if (
    typeof body.title !== "string" ||
    !values.title ||
    values.title.length > 100
  ) {
    errors.title = "프로젝트명은 1자 이상 100자 이하로 입력해주세요.";
  }

  if (
    (body.description !== undefined && typeof body.description !== "string") ||
    values.description.length > 2000
  ) {
    errors.description = "프로젝트 설명은 2000자 이하의 글로 입력해주세요.";
  }

  if (
    (input !== undefined && typeof input !== "string") ||
    (values.git_repo && !isGitHubRepository(values.git_repo))
  ) {
    errors.git_repo = "GitHub 저장소는 사용자/저장소 형식으로 선택해주세요.";
  }

  return {
    values,
    errors,
    fields: {
      title: values.title,
      description: values.description,
      git_repo: values.git_repo,
      ...custom.fields,
    },
  };
}

function projectNotFound(res: Response) {
  return res.status(404).render("error", {
    title: "프로젝트를 찾을 수 없습니다",
    statusCode: 404,
    message: "프로젝트가 없거나 접근할 수 없습니다.",
  });
}

function ownerFilter(req: Request) {
  const id = req.params.id;
  if (typeof id !== "string" || !mongoose.isObjectIdOrHexString(id))
    return null;

  return {
    _id: id,
    owner_id: req.session.userId!,
  };
}

async function findOwnedProject(req: Request) {
  const filter = ownerFilter(req);
  if (!filter) return null;
  return Project.findOne(filter).lean();
}

async function findAccessibleProject(req: Request) {
  const id = req.params.id;
  if (typeof id !== "string" || !mongoose.isObjectIdOrHexString(id))
    return null;

  return Project.findOne(projectAccessFilter(req.session.userId!, id)).lean();
}

type ProjectRecord = NonNullable<Awaited<ReturnType<typeof findOwnedProject>>>;

async function renderForm(
  req: Request,
  res: Response,
  project: ProjectRecord | null,
  req: Request,
  res: Response,
  project: ProjectRecord | null,
  values: ReturnType<typeof readProjectForm>["values"] & {
    totalWeeks?: string;
    weekPlans?: string[][];
  },
  errors: Record<string, string> = {},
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
    project,
    values,
    errors,
    error,
    repos,
    repoNotice,
    project,
    values,
    errors,
    error,
    repos,
    repoNotice,
    maxProjectWeeks,
    fieldTypes: projectFieldTypes,
    fieldLimits: projectFieldLimits,
    fieldTypes: projectFieldTypes,
    fieldLimits: projectFieldLimits,
  });
}

export async function getProjects(req: Request, res: Response) {
  const projects = await Project.find(projectAccessFilter(req.session.userId!))
    .sort({ created_at: -1 })
    .lean();

  let search = "";
  const searchInput = req.query.q;

  if (typeof searchInput === "string")
    search = searchInput.trim().slice(0, 100);

  let sort = "newest";
  const sortInput = req.query.sort;

  if (sortInput === "oldest" || sortInput === "title") sort = sortInput;
  const keyword = search.toLocaleLowerCase("ko-KR");
  const filtered = projects.filter((project) =>
    `${project.title}\n${project.description}`
      .toLocaleLowerCase("ko-KR")
      .includes(keyword),
  );

  if (sort === "oldest") filtered.reverse();
  if (sort === "title")
    filtered.sort((a, b) => a.title.localeCompare(b.title, "ko-KR"));

  const pageSize = 9;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  let requestedPage = 1;
  const pageInput = req.query.page;

  if (typeof pageInput === "string" && /^\d+$/.test(pageInput))
    requestedPage = Number(pageInput);

  const page = Math.min(totalPages, Math.max(1, requestedPage));
  const pageUrl = (page: number) =>
    `/projects?${new URLSearchParams({
      q: search,
      sort,
      page: String(page),
    })}`;

  const startIndex = (page - 1) * pageSize;
  const pageProjects = filtered
    .slice(startIndex, page * pageSize)
    .map((project) => ({
      ...project,
      git_repo: projectRepository(project),
      progress: {
        total: 0,
        completed: 0,
        percent: 0,
      },
    }));

  if (pageProjects.length) {
    const visibleIds = pageProjects.map((project) => project._id);
    const tasks = await Task.find({ project_id: { $in: visibleIds } })
      .select("project_id is_done")
      .lean();

    const counts = new Map<
      string,
      {
        total: number;
        completed: number;
      }
    >();

    for (const task of tasks) {
      const id = String(task.project_id);
      const count = counts.get(id) || {
        total: 0,
        completed: 0,
      };

      count.total++;
      if (task.is_done) count.completed++;
      counts.set(id, count);
    }

    for (const project of pageProjects) {
      const count = counts.get(String(project._id));
      if (!count) continue;
      project.progress = {
        total: count.total,
        completed: count.completed,
        percent: Math.round((count.completed / count.total) * 100),
      };
    }
  }

  let notice = "";
  if (req.query.deleted === "1") notice = "프로젝트를 삭제했습니다.";
  else if (req.query.left === "1") notice = "프로젝트에서 나왔습니다.";

  return res.render("projects/index", {
    title: "내 프로젝트들",
    projects: pageProjects,
    search,
    sort,
    page,
    totalPages,
    pageUrl,
    totalCount: projects.length,
    resultCount: filtered.length,
    notice,
    projects: pageProjects,
    search,
    sort,
    page,
    totalPages,
    pageUrl,
    totalCount: projects.length,
    resultCount: filtered.length,
    notice,
  });
}

export function newProject(req: Request, res: Response) {
  return renderForm(req, res, null, {
    title: "",
    description: "",
    git_repo: "",
    custom_fields: [],
    totalWeeks: "1",
    weekPlans: [[]],
  });
}

function readWeekPlans(body: Record<string, unknown>, preparing: boolean) {
  const raw = body.totalWeeks;
  const totalWeeks =
    typeof raw === "string" || typeof raw === "number" ? String(raw) : "";

  const count = Number(totalWeeks);
  const validCount =
    /^\d+$/.test(totalWeeks) && count >= 1 && count <= maxProjectWeeks;

  const errors: Record<string, string> = {};
  const fields = Object.keys(body).filter((key) => key.startsWith("weekPlan"));
  const fields = Object.keys(body).filter((key) => key.startsWith("weekPlan"));

  let visibleWeeks = validCount ? count : 1;

  for (const field of fields) {
    const week = Number(field.slice("weekPlan".length));
    if (
      !Number.isInteger(week) ||
      week < 1 ||
      week > maxProjectWeeks ||
      field !== `weekPlan${week}` ||
      (validCount && week > count)
    ) {
      if (!preparing)
        errors.totalWeeks = "선택한 기간 안의 주차만 등록해주세요.";
    } else if (!validCount) {
      visibleWeeks = Math.max(visibleWeeks, week);
    }
  }

  if (!validCount) {
    errors.totalWeeks = `총 주차 수는 1~${maxProjectWeeks} 사이의 정수로 입력해주세요.`;
  }

  const weekPlans = Array.from({ length: visibleWeeks }, (_, index) => {
    const week = index + 1;
    const key = `weekPlan${week}`;
    const plan = parseWeekPlan(body[key]);

    if (!preparing && plan.error) errors[key] = `${week}주차: ${plan.error}`;
    return plan.titles;
  });

  return {
    totalWeeks,
    weekPlans,
    errors,
  };
}

export async function createProject(req: Request, res: Response) {
  const body = req.body ?? {};
  const { values, errors, fields } = readProjectForm(body);
  const preparing = body.prepareWeeks === "1";
  const schedule = readWeekPlans(body, preparing);
  const formErrors = preparing
    ? schedule.errors
    : {
        ...errors,
        ...schedule.errors,
      };

  if (preparing || Object.keys(formErrors).length) {
    return renderForm(
      req,
      res,
      null,
      {
        ...values,
        totalWeeks: schedule.totalWeeks,
        weekPlans: schedule.weekPlans,
      },
      formErrors,
    );
    return renderForm(
      req,
      res,
      null,
      {
        ...values,
        totalWeeks: schedule.totalWeeks,
        weekPlans: schedule.weekPlans,
      },
      formErrors,
    );
  }

  const createdAt = new Date();
  const plans = schedule.weekPlans;
  const projectId = await Project.db.transaction(async (session) => {
    const [project] = await Project.create(
      [
        {
          ...fields,
          owner_id: req.session.userId!,
          created_at: createdAt,
          total_weeks: plans.length,
        },
      ],
      {
        session,
        ordered: true,
      },
    );
  const projectId = await Project.db.transaction(async (session) => {
    const [project] = await Project.create(
      [
        {
          ...fields,
          owner_id: req.session.userId!,
          created_at: createdAt,
          total_weeks: plans.length,
        },
      ],
      {
        session,
        ordered: true,
      },
    );

    if (!project) throw new Error("Project creation failed");
    await createWeeklyTasks(project._id, createdAt, plans, session);
    return project._id;
  });

  return res.redirect(303, `/project/${projectId}?created=1`);
}

export async function getProject(req: Request, res: Response) {
  const project = await findAccessibleProject(req);
  const project = await findAccessibleProject(req);
  if (!project) return projectNotFound(res);

  const tasks = await Task.find({ project_id: project._id })
    .select(
      "title deadline is_done complete_date completion_deadline scrum_week assignee_id",
    )
    .sort({ deadline: 1 })
    .lean();

  const people = await projectPeople(project, res.locals.currentUser);
  const assignedTasks = tasks.map((task) => ({
    ...task,
    assigneeName:
      people.find((person) => person.id === String(task.assignee_id))?.name ||
      "미지정",
  }));

  const createdAt = project.created_at ?? project._id.getTimestamp();
  const week = currentProjectWeek(createdAt, new Date());

  function tasksForWeek(weekNumber: number) {
    const start = weekDeadline(createdAt, weekNumber - 1);
    const end = weekDeadline(createdAt, weekNumber);
    return assignedTasks.filter((task) => {
    return assignedTasks.filter((task) => {
      if (task.scrum_week != null) return task.scrum_week === weekNumber;
      return task.deadline >= start && task.deadline < end;
    });
  }

  let notice = "";
  if (req.query.created === "1") notice = "프로젝트를 만들었습니다.";
  else if (req.query.updated === "1") notice = "프로젝트를 수정했습니다.";
  else if (req.query.joined === "1") notice = "프로젝트에 참여했습니다.";
  let notice = "";
  if (req.query.created === "1") notice = "프로젝트를 만들었습니다.";
  else if (req.query.updated === "1") notice = "프로젝트를 수정했습니다.";
  else if (req.query.joined === "1") notice = "프로젝트에 참여했습니다.";

  return res.render("projects/show", {
    title: project.title,
    project: {
      ...project,
      git_repo: projectRepository(project),
      custom_fields: projectFieldRows(project.custom_fields),
    },
    weekTasks: tasksForWeek(week),
    nextWeekTasks: tasksForWeek(week + 1),
    taskCompletion,
    totalCount: tasks.length,
    completedCount: tasks.filter((task) => task.is_done).length,
    isOwner: isProjectOwner(project, req.session.userId),
    notice,
  });
}

export async function editProject(req: Request, res: Response) {
  const project = await findOwnedProject(req);
  if (!project) return projectNotFound(res);
  return renderForm(req, res, project, {
    ...project,
    git_repo: projectRepository(project),
    custom_fields: projectFieldInputs(projectFieldRows(project.custom_fields)),
  });
}

export async function updateProject(req: Request, res: Response) {
  const project = await findOwnedProject(req);
  if (!project) return projectNotFound(res);

  const { values, errors, fields } = readProjectForm(
    req.body ?? {},
    projectRepository(project),
    projectFieldRows(project.custom_fields),
  );

  if (Object.keys(errors).length)
    return renderForm(req, res, project, values, errors);

  const updated = await Project.findOneAndUpdate(
    {
      _id: project._id,
      owner_id: req.session.userId!,
    },
    { $set: fields },
    { runValidators: true },
  );

  if (!updated) return projectNotFound(res);
  notifyProject(project._id);
  return res.redirect(303, `/project/${project._id}?updated=1`);
}

export async function deleteProject(req: Request, res: Response) {
  const filter = ownerFilter(req);
  if (!filter) return projectNotFound(res);

  const removed = await Project.db.transaction(async (session) => {
  const removed = await Project.db.transaction(async (session) => {
    const project = await Project.findOneAndDelete(filter, { session });
    if (!project) return false;
    const related = { project_id: project._id };
    await Task.deleteMany(related, { session });
    await Project.db.collection("scrums").deleteMany(related, { session });
    await Project.db.collection("scrumweeks").deleteMany(related, { session });
    return true;
  });

  if (!removed) return projectNotFound(res);
  notifyProject(req.params.id);
  return res.redirect(303, "/projects?deleted=1");
}

/**
 * @route GET /project/:id/github
 * @description Redirect to the project's GitHub repository.
 */
export async function redirectToProjectRepository(req: Request, res: Response) {
  const project = await findAccessibleProject(req);
  if (!project) return projectNotFound(res);

  const repository = projectRepository(project);
  if (!repository) {
    return res.status(404).render("error", {
      title: "GitHub 저장소를 찾을 수 없습니다",
      statusCode: 404,
      message: "이 프로젝트에 연결된 GitHub 저장소가 없습니다.",
    });
  }

  return res.redirect(302, `https://github.com/${repository}`);
}

export async function getProjectCommits(req: Request, res: Response) {
  const project = await findAccessibleProject(req);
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
