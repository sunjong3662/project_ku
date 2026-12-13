import { Router } from "express";
import {
  requireLogin,
  checkCsrfToken,
} from "../middlewares/auth_middleware.js";

import {
  getProjects,
  newProject,
  createProject,
  getProject,
  editProject,
  updateProject,
  deleteProject,
  redirectToProjectRepository,
  getProjectCommits,
} from "../controllers/project_controller.js";

import { collaborationRouter } from "./collaboration_router.js";

export const projectRouter = Router();
projectRouter.use(liveRouter);

projectRouter.use(["/projects", "/project"], requireLogin, checkCsrfToken);

projectRouter.get("/projects", getProjects);
projectRouter.route("/project").get(newProject).post(createProject);

projectRouter.route("/project/:id")
  .get(getProject)
  .put(updateProject)
  .delete(deleteProject);
  
projectRouter.get("/project/:id/edit", editProject);

projectRouter.get("/project/:id/github", redirectToProjectRepository);
projectRouter.get("/project/:id/commits", getProjectCommits);

projectRouter.use(collaborationRouter);
