import { Router } from "express";
import { requireLogin, checkCsrfToken } from "../middlewares/auth_middleware.js";
import {
    getProjects, newProject, createProject, getProject,
    editProject, updateProject, deleteProject,
} from "../controllers/project_controller.js";

export const projectRouter = Router();

// HTML 폼의 POST도 수정과 삭제 라우트로 보낼 수 있게 합니다.
projectRouter.use(["/projects", "/project"], (req, res, next) => {
    if (req.method === "POST" && ["PUT", "DELETE"].includes(req.body?._method)) {
        req.method = req.body._method;
    }
    next();
}, requireLogin, checkCsrfToken);

projectRouter.get("/projects", getProjects);
projectRouter.route("/project").get(newProject).post(createProject);
projectRouter.get("/project/:id/edit", editProject);
projectRouter.route("/project/:id")
    .get(getProject)
    .put(updateProject)
    .delete(deleteProject);
