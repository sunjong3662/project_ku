import { randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import User from "../models/user_model.js";

type DiscordUser = {
    id: string;
    username: string;
    global_name?: string | null;
    avatar?: string | null;
    email?: string | null;
};

function saveSession(req: Request) {
    return new Promise<void>((resolve, reject) => {
        req.session.save((err) => {
            if (err) {
                reject(err);
                return;
            }
            resolve();
        });
    });
}

function regenerateSession(req: Request) {
    return new Promise<void>((resolve, reject) => {
        req.session.regenerate((err) => {
            if (err) {
                reject(err);
                return;
            }
            resolve();
        });
    });
}

// [GET] /auth/discord
export const discordLogin = async (req: Request, res: Response) => {
    const clientId = process.env.DISCORD_CLIENT_ID;
    const clientSecret = process.env.DISCORD_CLIENT_SECRET;
    const redirectUri = process.env.DISCORD_REDIRECT_URI;

    if (!clientId || !clientSecret || !redirectUri) {
        return res.status(503).json({ error: "Discord 로그인 설정을 확인해주세요." });
    }

    // 로그인 요청과 콜백이 같은 사용자에게서 왔는지 확인할 값입니다.
    const state = randomBytes(32).toString("hex");
    req.session.discordState = state;
    req.session.discordStateCreatedAt = Date.now();

    const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: "identify",
        state,
    });

    try {
        await saveSession(req);
        res.redirect(`https://discord.com/oauth2/authorize?${params}`);
    } catch {
        res.status(500).json({ error: "로그인 요청을 저장하지 못했습니다." });
    }
};

// [GET] /auth/discord/callback
export const discordCallback = async (req: Request, res: Response) => {
    const code = req.query.code;
    const state = req.query.state;
    const savedState = req.session.discordState;
    const createdAt = req.session.discordStateCreatedAt;

    if (typeof state !== "string" || !savedState || state !== savedState) {
        return res.status(400).json({ error: "로그인 요청이 일치하지 않습니다. 다시 로그인해주세요." });
    }

    // 한 번 확인한 state는 다시 사용하지 않습니다.
    delete req.session.discordState;
    delete req.session.discordStateCreatedAt;
    try {
        await saveSession(req);
    } catch {
        return res.status(500).json({ error: "로그인 요청을 확인하지 못했습니다." });
    }

    if (!createdAt || Date.now() - createdAt > 5 * 60 * 1000) {
        return res.status(400).json({ error: "로그인 요청이 만료되었습니다. 다시 로그인해주세요." });
    }

    if (req.query.error) {
        return res.status(400).json({ error: "Discord 로그인이 취소되었거나 거절되었습니다." });
    }

    if (typeof code !== "string" || code.trim() === "") {
        return res.status(400).json({ error: "Discord 인증 코드가 없습니다." });
    }

    const clientId = process.env.DISCORD_CLIENT_ID;
    const clientSecret = process.env.DISCORD_CLIENT_SECRET;
    const redirectUri = process.env.DISCORD_REDIRECT_URI;
    if (!clientId || !clientSecret || !redirectUri) {
        return res.status(503).json({ error: "Discord 로그인 설정을 확인해주세요." });
    }

    let discordUser: DiscordUser;
    try {
        const tokenResponse = await fetch("https://discord.com/api/oauth2/token", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                client_id: clientId,
                client_secret: clientSecret,
                grant_type: "authorization_code",
                code,
                redirect_uri: redirectUri,
            }),
            signal: AbortSignal.timeout(10000),
        });

        if (!tokenResponse.ok) {
            return res.status(502).json({ error: "Discord 인증 코드를 확인하지 못했습니다." });
        }

        const token = await tokenResponse.json() as { access_token?: unknown } | null;
        if (!token || typeof token.access_token !== "string" || !token.access_token.trim()) {
            return res.status(502).json({ error: "Discord 인증 응답이 올바르지 않습니다." });
        }

        const userResponse = await fetch("https://discord.com/api/v10/users/@me", {
            headers: { Authorization: `Bearer ${token.access_token}` },
            signal: AbortSignal.timeout(10000),
        });

        if (!userResponse.ok) {
            return res.status(502).json({ error: "Discord 사용자 정보를 가져오지 못했습니다." });
        }

        const profile = await userResponse.json() as DiscordUser | null;
        if (!profile || typeof profile.id !== "string" || !/^\d+$/.test(profile.id)
            || typeof profile.username !== "string" || !profile.username.trim()) {
            return res.status(502).json({ error: "Discord 사용자 정보가 올바르지 않습니다." });
        }

        discordUser = {
            id: profile.id,
            username: profile.username,
            global_name: typeof profile.global_name === "string" ? profile.global_name : null,
            avatar: typeof profile.avatar === "string" ? profile.avatar : null,
            email: typeof profile.email === "string" ? profile.email : null,
        };
    } catch {
        return res.status(502).json({ error: "Discord에 연결하지 못했습니다. 잠시 후 다시 시도해주세요." });
    }

    try {
        // Discord ID가 같으면 기존 사용자의 표시 정보를 갱신합니다.
        const user = await User.findOneAndUpdate(
            { discord_id: discordUser.id },
            { $set: {
                name: discordUser.global_name || discordUser.username,
                avatar: discordUser.avatar || null,
                email: discordUser.email || null,
            } },
            { upsert: true, returnDocument: "after", runValidators: true },
        );

        if (!user) {
            return res.status(500).json({ error: "사용자 정보를 저장하지 못했습니다." });
        }

        // 로그인 전의 세션 ID를 로그인 후에도 계속 사용하지 않습니다.
        await regenerateSession(req);
        req.session.userId = user._id.toString();
        await saveSession(req);
        res.redirect("/projects");
    } catch {
        res.status(500).json({ error: "로그인을 처리하지 못했습니다. 다시 시도해주세요." });
    }
};

// [POST] /logout
export const logout = (req: Request, res: Response) => {
    req.session.destroy((err) => {
        if (err) {
            res.status(500).json({ error: "로그아웃을 처리하지 못했습니다." });
            return;
        }

        const cookieName = process.env.SESSION_COOKIE_NAME || "projectku.sid";
        res.clearCookie(cookieName, { path: "/" });
        res.redirect("/login");
    });
};
