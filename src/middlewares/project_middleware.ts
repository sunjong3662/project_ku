import type { Request, Response, NextFunction } from "express";
import mongoose from "mongoose";
import Project from "../models/project_model.js";
import Task from "../models/task_model.js";
import {
  isProjectOwner,
  projectAccessFilter,
} from "../module/project_access.js";

const notFound = (res: Response) =>
  res.status(404).render("error", {
    title: "찾을 수 없습니다",
    statusCode: 404,
    message: "프로젝트 또는 작업이 없거나 참여 권한이 없습니다.",
  });

export async function requireProjectMember(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const id = req.params.id;
  if (typeof id !== "string" || !mongoose.isObjectIdOrHexString(id))
    return notFound(res);

  const project = await Project.findOne(
    projectAccessFilter(req.session.userId!, id),
  );

  if (!project) return notFound(res);
  res.locals.project = project;
  res.locals.isOwner = isProjectOwner(project, req.session.userId);
  next();
}

export function requireProjectOwner(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  if (!isProjectOwner(res.locals.project, req.session.userId)) {
    return res.status(403).render("error", {
      title: "소유자만 변경할 수 있습니다",
      statusCode: 403,
      message:
        "초대와 구성원 관리, 프로젝트 설정·삭제는 소유자만 할 수 있습니다.",
    });

  }
  next();
}

export async function requireTaskMember(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const id = req.params.id;
  if (typeof id !== "string" || !mongoose.isObjectIdOrHexString(id))
    return notFound(res);

  const task = await Task.findById(id);
  if (!task) return notFound(res);
  const project = await Project.findOne(
    projectAccessFilter(req.session.userId!, task.project_id),
  );

  if (!project) return notFound(res);
  res.locals.task = task;
  res.locals.project = project;
  res.locals.isOwner = isProjectOwner(project, req.session.userId);
  next();
}
