import { Router } from "express";
import {
    discordCallback,
    discordLogin,
    logout,
} from "../controllers/auth_controller.js";

export const authRouter = Router();

authRouter.get("/auth/discord", discordLogin);
authRouter.get("/auth/discord/callback", discordCallback);
authRouter.post("/logout", logout);
