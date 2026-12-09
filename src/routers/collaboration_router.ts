import { Router } from "express";
import { requireLogin, checkCsrfToken } from "../middlewares/auth_middleware.js";
import { requireProjectMember, requireProjectOwner } from "../middlewares/project_middleware.js";
import {
  showMembers,
  createInvite,
  revokeInvite,
  rememberInvite,
  showInvite,
  acceptInvite,
  removeMember,
  leaveProject,
} from "../controllers/team_controller.js";
import {
  showScrum,
  createScrum,
  editScrumPage,
  updateScrum,
  deleteScrum,
} from "../controllers/scrum_controller.js";

export const collaborationRouter = Router();
// /project 아래 요청은 부모 projectRouter의 로그인·CSRF 검사를 먼저 거칩니다.
collaborationRouter.get("/project/:id/members", requireProjectMember, showMembers);
collaborationRouter.post(
  "/project/:id/invite",
  requireProjectMember,
  requireProjectOwner,
  createInvite,
);
collaborationRouter.post(
  "/project/:id/invite/revoke",
  requireProjectMember,
  requireProjectOwner,
  revokeInvite,
);
collaborationRouter.post(
  "/project/:id/members/:userId/remove",
  requireProjectMember,
  requireProjectOwner,
  removeMember,
);
collaborationRouter.post("/project/:id/leave", requireProjectMember, leaveProject);
collaborationRouter.get("/project/:id/scrum", requireProjectMember, showScrum);
collaborationRouter.post("/project/:id/scrum", requireProjectMember, createScrum);
collaborationRouter.get("/project/:id/scrum/:scrumId/edit", requireProjectMember, editScrumPage);
collaborationRouter.put("/project/:id/scrum/:scrumId", requireProjectMember, updateScrum);
collaborationRouter.delete("/project/:id/scrum/:scrumId", requireProjectMember, deleteScrum);
collaborationRouter.get("/invite/:token", rememberInvite, requireLogin, showInvite);
collaborationRouter.post(
  "/invite/:token",
  rememberInvite,
  requireLogin,
  checkCsrfToken,
  acceptInvite,
);
