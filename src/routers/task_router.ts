import { Router } from "express";
import {
  completeTask,
  createTask,
  createTaskPage,
  deleteTask,
  editTask,
  getCompletePage,
  getEditPage,
  getTask,
  getTaskAttachment,
  getTaskPhoto,
  getTasks,
  reopenTask,
  saveTaskEvidence,
} from "../controllers/task_controller.js";

import {
  checkCsrfToken,
  requireLogin,
} from "../middlewares/auth_middleware.js";

import { parseTaskUploads } from "../middlewares/upload_middleware.js";
import {
  requireProjectMember,
  requireTaskMember,
} from "../middlewares/project_middleware.js";

const router = Router();

router.get("/project/:id/tasks", requireLogin, requireProjectMember, getTasks);

router
  .route("/project/:id/task")
  .all(requireLogin, requireProjectMember)
  .get(createTaskPage)
  .post(checkCsrfToken, createTask);

router.use(
  "/task/:id",
  requireLogin,
  (req, res, next) => {
    const method = req.query._method;
    if (req.method === "POST" && (method === "PUT" || method === "DELETE")) {
      req.method = method;
    }
    next();
  },
  requireTaskMember,
);

router
  .route("/task/:id")
  .get(getTask)
  .put(parseTaskUploads, checkCsrfToken, editTask)
  .delete(checkCsrfToken, deleteTask);

router.get("/task/:id/edit", getEditPage);
router
  .route("/task/:id/complete")
  .get(getCompletePage)
  .post(parseTaskUploads, checkCsrfToken, completeTask);

router.post(
  "/task/:id/evidence",
  parseTaskUploads,
  checkCsrfToken,
  saveTaskEvidence,
);
router.post("/task/:id/reopen", parseTaskUploads, checkCsrfToken, reopenTask);

router.get("/task/:id/photo", getTaskPhoto);
router.get("/task/:id/attachment", getTaskAttachment);

export default router;
