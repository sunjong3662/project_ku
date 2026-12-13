import { createHash, randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import User from "../models/user_model.js";
import { encryptGitHubToken } from "../module/github_module.js";

type DiscordUser = {
  id: string;
  username: string;
  global_name?: string | null;
  avatar?: string | null;
};

type GitHubTokenResponse =
  | {
      access_token: string;
      scope?: string;
    }
  | { error: string };

const sendAuthError = (req: Request, res: Response, status: number, message: string) => {
  res.set("Cache-Control", "no-store");
  if (req.accepts(["json", "html"]) === "html") {
    const isLogout = req.path === "/logout";
    return res.status(status).render("auth/error", {
      title: isLogout
        ? "로그아웃을 완료하지 못했습니다"
        : "로그인을 완료하지 못했습니다",
      statusCode: status,
      message,
      retryUrl: isLogout ? "/projects" : "/auth/discord",
      retryLabel: isLogout ? "프로젝트로 돌아가기" : "다시 로그인",
    });
  }

  return res.status(status).json({ error: message });
};

const saveSession = (req: Request) => {
  return new Promise<void>((resolve, reject) => {
    req.session.save((err) => {
      if (err) return reject(err);
      resolve();
    });
  });
}

const regenerateSession = (req: Request) => {
  return new Promise<void>((resolve, reject) => {
    req.session.regenerate((err) => {
      if (err) return reject(err);
      resolve();
    });
  });
}

/**
 * @route GET /login
 * @description Show Login Page
 */
export function showLoginPage(req: Request, res: Response) {
  return (req.session.userId) 
    ? res.redirect("/projects") 
    : res.render("login", { title: "로그인" });
}

/**
 * @route GET /auth/discord
 * @description Start Discord sign-in.
 */
export const discordLogin = async (req: Request, res: Response) => {
  const clientId = process.env.DISCORD_CLIENT_ID;
  const clientSecret = process.env.DISCORD_CLIENT_SECRET;
  const redirectUri = process.env.DISCORD_REDIRECT_URI;
  const clientId = process.env.DISCORD_CLIENT_ID;
  const clientSecret = process.env.DISCORD_CLIENT_SECRET;
  const redirectUri = process.env.DISCORD_REDIRECT_URI;

  if (!clientId || !clientSecret || !redirectUri) {
    return sendAuthError(req, res, 503, "Discord 로그인 설정을 확인해주세요.");
  }
  if (!clientId || !clientSecret || !redirectUri) {
    return sendAuthError(req, res, 503, "Discord 로그인 설정을 확인해주세요.");
  }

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
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "identify",
    state,
  });

  try {
    await saveSession(req);
    return res.redirect(`https://discord.com/oauth2/authorize?${params}`);
  } catch {
    sendAuthError(req, res, 500, "로그인 요청을 저장하지 못했습니다.");
  }
};

/**
 * @route GET /auth/discord/callback
 * @description Complete Discord sign-in.
 */
export const discordCallback = async (req: Request, res: Response) => {
  const code = req.query.code;
  const state = req.query.state;
  const savedState = req.session.discordState;
  const createdAt = req.session.discordStateCreatedAt;

  if (typeof state !== "string" || !savedState || state !== savedState) {
    return sendAuthError(req, res,
      400, "로그인 요청이 일치하지 않습니다. 다시 로그인해주세요.");
  }

  delete req.session.discordState;
  delete req.session.discordStateCreatedAt;
  try {
    await saveSession(req);
  } catch {
    return sendAuthError(req, res, 500, "로그인 요청을 확인하지 못했습니다.");
  }

  if (!createdAt || Date.now() - createdAt > 5 * 60 * 1000) {
    return sendAuthError(req, res, 
      400, "로그인 요청이 만료되었습니다. 다시 로그인해주세요.");
  }

  if (req.query.error) {
    return sendAuthError(req, res,
      400, "Discord 로그인이 취소되었거나 거절되었습니다.");
  }

  if (typeof code !== "string" || code.trim() === "") {
    return sendAuthError(req, res, 400, "Discord 인증 코드가 없습니다.");
  }
  if (typeof code !== "string" || code.trim() === "") {
    return sendAuthError(req, res, 400, "Discord 인증 코드가 없습니다.");
  }

  const clientId = process.env.DISCORD_CLIENT_ID;
  const clientSecret = process.env.DISCORD_CLIENT_SECRET;
  const redirectUri = process.env.DISCORD_REDIRECT_URI;

  if (!clientId || !clientSecret || !redirectUri) {
    return sendAuthError(req, res, 503, "Discord 로그인 설정을 확인해주세요.");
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
      return sendAuthError(req, res,
        502, "Discord 인증 코드를 확인하지 못했습니다.");
    }

    const token = (await tokenResponse.json()) as { access_token: string };

    const userResponse = await fetch("https://discord.com/api/v10/users/@me", {
      headers: { Authorization: `Bearer ${token.access_token}` },
      signal: AbortSignal.timeout(10000),
    });
    const userResponse = await fetch("https://discord.com/api/v10/users/@me", {
      headers: { Authorization: `Bearer ${token.access_token}` },
      signal: AbortSignal.timeout(10000),
    });

    if (!userResponse.ok) {
      return sendAuthError(req, res,
        502, "Discord 사용자 정보를 가져오지 못했습니다.");
    }

    discordUser = (await userResponse.json()) as DiscordUser;
  } catch {
    return sendAuthError(req, res,
      502, "Discord에 연결하지 못했습니다. 잠시 후 다시 시도해주세요.");
  }

  try {
    const user = await User.findOneAndUpdate(
      { discord_id: discordUser.id },
      {
        $set: {
          name: discordUser.global_name || discordUser.username,
          avatar: discordUser.avatar || null,
        },
      },
      {
        upsert: true,
        returnDocument: "after",
        runValidators: true,
      },
    );

    if (!user) {
      return sendAuthError(req, res, 500, "사용자 정보를 저장하지 못했습니다.");
    }
    if (!user) {
      return sendAuthError(req, res, 500, "사용자 정보를 저장하지 못했습니다.");
    }

    const pendingInvite = req.session.pendingInvite;

    await regenerateSession(req);
    req.session.userId = user._id.toString();
    await saveSession(req);

    return res.redirect(pendingInvite ? `/invite/${pendingInvite}` : "/projects");
  } catch {
    sendAuthError(req, res,
      500, "로그인을 처리하지 못했습니다. 다시 시도해주세요.");
  }
};

/**
 * @route POST /logout
 * @description End the current session.
 */
export const logout = (req: Request, res: Response) => {
  req.session.destroy((err) => {
    if (err) {
      sendAuthError(req, res, 500, "로그아웃을 처리하지 못했습니다.");
      return;
    }
  req.session.destroy((err) => {
    if (err) {
      sendAuthError(req, res, 500, "로그아웃을 처리하지 못했습니다.");
      return;
    }

    const cookieName = process.env.SESSION_COOKIE_NAME || "projectku.sid";
    res.clearCookie(cookieName, { path: "/" });
    res.redirect("/login");
  });
    const cookieName = process.env.SESSION_COOKIE_NAME || "projectku.sid";
    res.clearCookie(cookieName, { path: "/" });
    res.redirect("/login");
  });
};

/**
 * @route POST /auth/github
 * @description Start linking a GitHub account.
 */
export async function githubLogin(req: Request, res: Response) {
  const clientId = process.env.GITHUB_CLIENT_ID;
  const redirectUri = process.env.GITHUB_REDIRECT_URI;
  const userId = req.session.userId;

  if (!userId) return res.sendStatus(401);
  if (!clientId || !redirectUri || !process.env.GITHUB_CLIENT_SECRET) {
    return res.sendStatus(503);
  }

  const state = randomBytes(32).toString("hex");
  const codeVerifier = randomBytes(64).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");

  req.session.githubOAuth = {
    userId,
    state,
    verifier: codeVerifier,
    createdAt: Date.now(),
    linkVersion: res.locals.currentUser.github_link_version,
  };
  await saveSession(req);

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: "repo",
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  });

  return res.redirect(303,`https://github.com/login/oauth/authorize?${params}`);
}

/**
 * @route GET /auth/github/callback
 * @description Finish linking the GitHub account.
 */
export async function githubCallback(req: Request, res: Response) {
  const flow = req.session.githubOAuth;
  const { code, state } = req.query;

  if (!flow?.verifier || flow.userId !== req.session.userId || state !== flow.state) {
    return res.status(400).send("GitHub 연동 요청이 일치하지 않습니다.");
  }

  const codeVerifier = flow.verifier;
  delete flow.verifier;
  await saveSession(req);

  if (
    Date.now() - flow.createdAt > 5 * 60 * 1000 ||
    req.query.error ||
    typeof code !== "string" || !code.trim()
  ) {
    return res.status(400).send("프로필에서 GitHub 연동을 다시 시작해주세요.");
  }

  const clientId = process.env.GITHUB_CLIENT_ID;
  const clientSecret = process.env.GITHUB_CLIENT_SECRET;
  const redirectUri = process.env.GITHUB_REDIRECT_URI;

  if (!clientId || !clientSecret || !redirectUri) return res.sendStatus(503);

  let grant: GitHubTokenResponse | undefined;
  try {
    const response = await fetch("https://github.com/login/oauth/access_token",
      {
        headers: { Accept: "application/json" },
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          redirect_uri: redirectUri,
          code_verifier: codeVerifier,
        }),
      },
    );

    if (response.ok) grant = (await response.json()) as GitHubTokenResponse;
  } catch {
    return res.status(502).send("GitHub 인증 서버에 연결하지 못했습니다.");
  }

  if (!grant || "error" in grant || !grant.access_token) {
    return res.status(502).send("GitHub 인증 코드를 확인하지 못했습니다.");
  }

  const sessionExists = await new Promise<boolean>((resolve) => {
    req.session.reload((err) => resolve(!err));
  });

  const userId = req.session?.userId;
  if (
    !sessionExists ||
    userId !== flow.userId ||
    req.session.githubOAuth?.state !== state
  ) {
    return res.status(400).send("GitHub 연동 요청이 종료되었습니다.");
  }

  delete req.session.githubOAuth;
  await saveSession(req);

  const result = await User.updateOne(
    {
      _id: userId,
      github_link_version: flow.linkVersion ?? { $exists: false },
    },
    {
      $set: {
        github_access_token: encryptGitHubToken(userId, grant.access_token),
        github_has_repo_scope:
          grant.scope?.split(",").includes("repo") ?? false,
      },
      $inc: { github_link_version: 1 },
    },
  );

  if (!result.matchedCount) {
    return res.status(409).send(
      "GitHub 연동 상태가 변경되었습니다. 다시 시도해주세요.",
    );
  }

  return res.redirect(303, "/profile?github=1");
}

/**
 * @route POST /auth/github/logout
 * @description Disconnect the GitHub account.
 */
export async function logoutGithub(req: Request, res: Response) {
  delete req.session.githubOAuth;
  await saveSession(req);

  const result = await User.updateOne(
    { _id: req.session.userId },
    {
      $unset: {
        github_access_token: 1,
        github_has_repo_scope: 1,
      },
      $inc: { github_link_version: 1 },
    },
  );

  if (!result.matchedCount) return res.sendStatus(404);
  return res.redirect(303, "/profile");
}
