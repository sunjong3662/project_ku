import { Router } from "express";
import {
    discordCallback,
    discordLogin,
    githubCallback,
    githubLogin,
    logout,
    logoutGithub,
    showProfilePage,
} from "../controllers/auth_controller.js";
import { checkCsrfToken, requireLogin } from "../middlewares/auth_middleware.js";

export const authRouter = Router();

authRouter.get("/auth/discord", discordLogin);
authRouter.get("/auth/discord/callback", discordCallback);

authRouter.post("/auth/github", requireLogin, checkCsrfToken, githubLogin);
authRouter.get("/auth/github/callback", requireLogin, githubCallback);
authRouter.post("/logout-github", requireLogin, checkCsrfToken, logoutGithub);

authRouter.get("/profile", requireLogin, showProfilePage);
authRouter.post("/logout", requireLogin, checkCsrfToken, logout);
