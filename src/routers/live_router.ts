import { Router } from "express";
import mongoose from "mongoose";
import { requireLogin } from "../middlewares/auth_middleware.js";
import { requireProjectMember } from "../middlewares/project_middleware.js";
import { getProjectLive, streamProject } from "../controllers/live_controller.js";

export const liveRouter = Router();
liveRouter.use(
  ["/project/:id/events", "/project/:id/live"],
  (req, res, next) => {
    if (!req.session.userId || !mongoose.isObjectIdOrHexString(req.session.userId)) {
      return res.status(401).json({ error: "다시 로그인해주세요." });
    }
    return requireLogin(req, res, next);
  },
  requireProjectMember,
);
liveRouter.get("/project/:id/events", streamProject);
liveRouter.get("/project/:id/live", getProjectLive);
