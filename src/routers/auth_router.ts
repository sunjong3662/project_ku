import { Router } from "express";
import {
  discordCallback,
  discordLogin,
  githubCallback,
  githubLogin,
  logout,
  logoutGithub,
  showLoginPage,
} from "../controllers/auth_controller.js";

import {
  showProfilePage,
  saveProfile,
  showPublicProfile,
  showProfilePreview,
} from "../controllers/profile_controller.js";

import {
  checkCsrfToken,
  requireLogin,
} from "../middlewares/auth_middleware.js";

export const authRouter = Router();

authRouter.get("/auth/discord", discordLogin);
authRouter.get("/auth/discord/callback", discordCallback);

authRouter.post("/auth/github", requireLogin, checkCsrfToken, githubLogin);
authRouter.get("/auth/github/callback", requireLogin, githubCallback);
authRouter.post("/auth/github/logout", requireLogin, checkCsrfToken, logoutGithub);

authRouter.get("/profile", requireLogin, showProfilePage);
authRouter.post("/profile", requireLogin, checkCsrfToken, saveProfile);
authRouter.get("/profile/preview", requireLogin, showProfilePreview);

authRouter.get("/u/:id", showPublicProfile);

authRouter.get("/login", showLoginPage);
authRouter.post("/logout", requireLogin, checkCsrfToken, logout);
