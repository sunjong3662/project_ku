import { Router } from "express";
import {
  createTask, createTaskPage, deleteTask, editTask, getCompletePage,
  getTask, getTaskAttachment, getTaskPhoto, getTasks,
  requireOwnedProject, requireOwnedTask,
} from "../controllers/task_controller.js";
import { checkCsrfToken, requireLogin } from "../middlewares/auth_middleware.js";
import { parseTaskUploads } from "../middlewares/upload_middleware.js";

const router = Router();

router.get("/project/:id/tasks", requireLogin, requireOwnedProject, getTasks);
router.route("/project/:id/task")
  .all(requireLogin, requireOwnedProject)
  .get(createTaskPage)
  .post(checkCsrfToken, createTask);

router.use("/task/:id", requireLogin, (req, res, next) => {
  const method = req.query._method;
  if (req.method === "POST" && (method === "PUT" || method === "DELETE")) {
    req.method = method;
  }
  next();
}, requireOwnedTask);

router.route("/task/:id")
  .get(getTask)
  .put(parseTaskUploads, checkCsrfToken, editTask)
  .delete(checkCsrfToken, deleteTask);
router.get("/task/:id/edit", getCompletePage);
router.get("/task/:id/photo", getTaskPhoto);
router.get("/task/:id/attachment", getTaskAttachment);

export default router;
