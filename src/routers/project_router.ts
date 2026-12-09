import { Router } from "express";
import { requireLogin, checkCsrfToken } from "../middlewares/auth_middleware.js";
import {
  getProjects,
  newProject,
  createProject,
  getProject,
  editProject,
  updateProject,
  deleteProject,
  getProjectCommits,
} from "../controllers/project_controller.js";
import { collaborationRouter } from "./collaboration_router.js";
import { liveRouter } from "./live_router.js";

export const projectRouter = Router();
projectRouter.use(liveRouter);

projectRouter.use(
  ["/projects", "/project"],
  requireLogin,
  (req, res, next) => {
    const method = req.body?._method;
    if (req.method === "POST" && (method === "PUT" || method === "DELETE")) {
      req.method = method;
    }
    next();
  },
  checkCsrfToken,
);

projectRouter.get("/projects", getProjects);
projectRouter.route("/project").get(newProject).post(createProject);
projectRouter.get("/project/:id/edit", editProject);
projectRouter.route("/project/:id").get(getProject).put(updateProject).delete(deleteProject);
projectRouter.get("/project/:id/commits", getProjectCommits);
projectRouter.use(collaborationRouter);
