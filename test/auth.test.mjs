import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import methodOverride from "method-override";
import mongoose from "mongoose";
import { authRouter } from "../dist/routers/auth_router.js";
import { projectRouter } from "../dist/routers/project_router.js";
import { projectRouter } from "../dist/routers/project_router.js";
import User from "../dist/models/user_model.js";
import Project from "../dist/models/project_model.js";
import {
  encryptGitHubToken,
  getBranches,
  getCommits,
  getRepositories,
  GitHubApiError,
} from "../dist/module/github_module.js";

const nativeFetch = globalThis.fetch;
const originalUpsert = User.findOneAndUpdate;
const originalFindUser = User.findById;
const originalUpdateUser = User.updateOne;
const originalFindProjects = Project.find;
const sessionSecret = "isolated-auth-test-session-secret";
const environmentKeys = [
  "DISCORD_CLIENT_ID",
  "DISCORD_CLIENT_SECRET",
  "DISCORD_REDIRECT_URI",
  "SESSION_COOKIE_NAME",
  "SESSION_SECRET",
  "GITHUB_CLIENT_ID",
  "GITHUB_CLIENT_SECRET",
  "GITHUB_REDIRECT_URI",
];

const databaseUserId = "507f1f77bcf86cd799439011";
const discordProfile = {
  id: "123456789012345678",
  username: "test-discord-user",
  avatar: "test-avatar-hash",
  email: "discord-user@example.test",
};

const accessToken = "test-discord-access-token";
const refreshToken = "test-discord-refresh-token";

let previousEnvironment;
let store;
let server;
let baseUrl;
let providerCalls;
let databaseCalls;
let tokenResponse;
let profileResponse;
let githubTokenResponse;
let databaseUser;

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function allSessions() {
  return new Promise((resolve, reject) => {
    store.all((error, sessions) => (error ? reject(error) : resolve(sessions)));
  });
}

function replaceSession(id, value) {
  return new Promise((resolve, reject) => {
    store.set(id, value, (error) => (error ? reject(error) : resolve()));
  });
}

function cookieFrom(response) {
  return response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith("projectku.sid="))
    ?.split(";", 1)[0];
}

function request(path, { cookie, ...options } = {}) {
  return nativeFetch(`${baseUrl}${path}`, {
    ...options,
    redirect: "manual",
    headers: {
      ...options.headers,
      ...(cookie ? { cookie } : {}),
    },
  });
}

async function beginLogin() {
  const response = await request("/auth/discord");

  assert.equal(response.status, 302);

  const authorization = new URL(response.headers.get("location"));
  const state = authorization.searchParams.get("state");
  const sessions = await allSessions();
  const entry = Object.entries(sessions).find(
    ([, value]) => value.discordState === state,
  );

  assert.ok(entry, "The authorization state must be saved before redirecting");
  return {
    response,
    authorization,
    state,
    cookie: cookieFrom(response),
    sessionId: entry[0],
    sessionData: entry[1],
  };
}

async function completeLogin(login) {
  return request(`/auth/discord/callback?state=${login.state}&code=test-authorization-code`, {
    cookie: login.cookie,
  });
}

describe("OAuth authentication", { concurrency: false }, () => {
  beforeEach(async () => {
    previousEnvironment = Object.fromEntries(
      environmentKeys.map((key) => [key, process.env[key]]),
    );

    process.env.DISCORD_CLIENT_ID = "test-discord-client-id";
    process.env.DISCORD_CLIENT_SECRET = "test-discord-client-secret";
    process.env.DISCORD_REDIRECT_URI =
      "http://localhost:3000/auth/discord/callback";

    process.env.SESSION_COOKIE_NAME = "projectku.sid";
    process.env.SESSION_SECRET = sessionSecret;

    process.env.GITHUB_CLIENT_ID = "test-github-client";
    process.env.GITHUB_CLIENT_SECRET = "test-github-secret";
    process.env.GITHUB_REDIRECT_URI = "http://localhost/auth/github/callback";
    githubTokenResponse = () =>
      jsonResponse({
        access_token: "test-github-token",
        scope: "read:user,repo,user:email",
      });

    databaseUser = {
      _id: databaseUserId,
      name: "Tester",
    };

    User.findById = (id) => ({
      select: (fields) => ({
        lean: async () => {
          if (String(id) !== databaseUserId) return null;
          const keys = fields.split(" ");
          return Object.fromEntries(
            Object.entries(databaseUser).filter(([key]) => keys.includes(key)),
          );
        },
      }),
    });

    User.updateOne = async (filter, update) => {
      assert.equal(String(filter._id), databaseUserId);
      const version = filter.github_link_version;
      const expected = version?.$exists === false ? undefined : version;
      if (
        version !== undefined &&
        databaseUser.github_link_version !== expected
      ) {
        return { matchedCount: 0 };
      }

      Object.assign(databaseUser, update.$set);
      for (const key of Object.keys(update.$unset ?? {})) {
        delete databaseUser[key];
      }

      for (const [key, amount] of Object.entries(update.$inc ?? {})) {
        databaseUser[key] = (databaseUser[key] ?? 0) + amount;
      }

      return { matchedCount: 1 };
    };

    Project.find = () => ({
      select: () => ({ sort: () => ({ lean: async () => [] }) }),
    });

    providerCalls = [];
    databaseCalls = [];
    tokenResponse = () =>
      jsonResponse({
        access_token: accessToken,
        refresh_token: refreshToken,
        token_type: "Bearer",
      });

    profileResponse = () => jsonResponse(discordProfile);

    // Only the expected provider requests are mocked. Any other fetch made
    // by production code fails instead of reaching an external service.
    globalThis.fetch = async (input, options = {}) => {
      const url = String(input instanceof Request ? input.url : input);
      providerCalls.push({
        url,
        options,
      });

      if (url === "https://discord.com/api/oauth2/token") {
        return tokenResponse(input, options);
      }

      if (url === "https://discord.com/api/v10/users/@me") {
        return profileResponse(input, options);
      }

      if (url === "https://github.com/login/oauth/access_token") {
        return githubTokenResponse(input, options);
      }

      const endpoint = new URL(url);
      if (
        endpoint.pathname === "/user/repos" &&
        endpoint.origin === "https://api.github.com"
      ) {
        return jsonResponse([{ full_name: "owner/private-project" }]);
      }

      throw new Error(
        `Unexpected network request in authentication test: ${url}`,
      );
    };

    User.findOneAndUpdate = async (...args) => {
      databaseCalls.push(args);
      return {
        _id: new mongoose.Types.ObjectId(databaseUserId),
        discord_id: discordProfile.id,
      };
    };

    store = new session.MemoryStore();
    const app = express();
    app.set("view engine", "ejs");
    app.set("views", fileURLToPath(new URL("../views", import.meta.url)));
    app.use(express.urlencoded({ extended: false }));
    app.use(methodOverride("_method"));
    app.use(
      session({
        name: "projectku.sid",
        secret: sessionSecret,
        store,
        resave: false,
        saveUninitialized: false,
        cookie: {
          httpOnly: true,
          sameSite: "lax",
        },
      }),
    );

    app.use(authRouter);
    app.use(projectRouter);
    app.use(projectRouter);
    server = await new Promise((resolve, reject) => {
      const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
      listener.once("error", reject);
    });

    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  afterEach(async () => {
    globalThis.fetch = nativeFetch;
    User.findOneAndUpdate = originalUpsert;
    User.findById = originalFindUser;
    User.updateOne = originalUpdateUser;
    Project.find = originalFindProjects;
    for (const key of environmentKeys) {
      if (previousEnvironment[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnvironment[key];
    }

    if (server) {
      server.closeAllConnections();
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });

      server = undefined;
    }
  });

  it(
    "redirects to Discord with identify scope and a saved random state",
    async () => {
      const login = await beginLogin();

      assert.equal(login.authorization.origin, "https://discord.com");
      assert.equal(login.authorization.pathname, "/oauth2/authorize");
      assert.equal(
        login.authorization.searchParams.get("client_id"),
        process.env.DISCORD_CLIENT_ID,
      );

      assert.equal(
        login.authorization.searchParams.get("response_type"),
        "code",
      );

      assert.equal(login.authorization.searchParams.get("scope"), "identify");
      assert.equal(
        login.authorization.searchParams.get("redirect_uri"),
        process.env.DISCORD_REDIRECT_URI,
      );

      assert.match(login.state, /^[a-f0-9]{64}$/);
      assert.equal(typeof login.sessionData.discordStateCreatedAt, "number");
      assert.ok(Date.now() - login.sessionData.discordStateCreatedAt < 5_000);
      assert.ok(login.cookie);
      assert.equal(providerCalls.length, 0);
      assert.equal(databaseCalls.length, 0);
      assert.ok(
        !login.authorization.href.includes(process.env.DISCORD_CLIENT_SECRET),
      );
    },
  );

  it("returns 503 when Discord configuration is incomplete", async () => {
    for (const key of environmentKeys.filter((key) =>
      key.startsWith("DISCORD_"),
    )) {
      const savedValue = process.env[key];
      delete process.env[key];
      const response = await request("/auth/discord");

      assert.equal(response.status, 503, `Missing ${key}`);

      process.env[key] = savedValue;
    }

    assert.equal(providerCalls.length, 0);
    assert.equal(databaseCalls.length, 0);
  });

  it(
    "shows a retry page for browser requests while keeping JSON errors " +
      "for API clients",
    async () => {
      delete process.env.DISCORD_CLIENT_ID;
      const browser = await request(
        "/auth/discord",
        { headers: { accept: "text/html" } },
      );

      assert.equal(browser.status, 503);
      assert.match(browser.headers.get("content-type"), /text\/html/);
      assert.equal(browser.headers.get("cache-control"), "no-store");

      const html = await browser.text();

      assert.ok(html.includes("로그인을 완료하지 못했습니다"));
      assert.ok(html.includes('href="/auth/discord"'));

      const api = await request(
        "/auth/discord",
        { headers: { accept: "application/json" } },
      );

      assert.equal(api.status, 503);
      assert.deepEqual(await api.json(), { error: "Discord 로그인 설정을 확인해주세요." });
      assert.equal(providerCalls.length, 0);
    },
  );

  it(
    "renders canceled and expired browser logins without exposing or " +
      "reusing the old state",
    async () => {
      for (const reason of ["canceled", "expired"]) {
        const login = await beginLogin();
        if (reason === "expired") {
          await replaceSession(login.sessionId, {
            ...login.sessionData,
            discordStateCreatedAt: Date.now() - 6 * 60_000,
          });
        }

        const response = await request(
          `/auth/discord/callback?state=${login.state}&${reason === "canceled" ? "error=access_denied" : "code=test-code"}`,
          {
            cookie: login.cookie,
            headers: { accept: "text/html" },
          },
        );

        const html = await response.text();

        assert.equal(response.status, 400);
        assert.match(response.headers.get("content-type"), /text\/html/);
        assert.ok(html.includes('href="/auth/discord"'));
        assert.ok(!html.includes(login.state));
        assert.ok(!html.includes("test-code"));
        assert.equal((await completeLogin(login)).status, 400);
      }

      assert.equal(providerCalls.length, 0);
      assert.equal(databaseCalls.length, 0);
    },
  );

  it(
    "lets a browser restart login after a provider failure without " +
      "leaking response details",
    async () => {
      tokenResponse = () =>
        jsonResponse(
          {
            error: "private-provider-detail",
            access_token: accessToken,
          },
          401,
        );

      const login = await beginLogin();
      const response = await request(
        `/auth/discord/callback?state=${login.state}&code=test-code`,
        {
          cookie: login.cookie,
          headers: { accept: "text/html" },
        },
      );

      const html = await response.text();

      assert.equal(response.status, 502);
      assert.ok(html.includes('href="/auth/discord"'));

      for (const value of ["private-provider-detail", accessToken, login.state])
        assert.ok(!html.includes(value));

      const retry = await request("/auth/discord", {
        cookie: login.cookie,
        headers: { accept: "text/html" },
      });

      assert.equal(retry.status, 302);
      assert.notEqual(
        new URL(retry.headers.get("location")).searchParams.get("state"),
        login.state,
      );
    },
  );

  it(
    "upserts the Discord user, rotates the session ID and retains only " +
      "the local user ID",
    async () => {
      const login = await beginLogin();
      const response = await completeLogin(login);

      assert.equal(response.status, 302);
      assert.equal(response.headers.get("location"), "/projects");

      const authenticatedCookie = cookieFrom(response);

      assert.ok(authenticatedCookie);
      assert.notEqual(authenticatedCookie, login.cookie);

      assert.equal(providerCalls.length, 2);
      assert.equal(providerCalls[0].options.method?.toUpperCase(), "POST");

      const tokenForm = new URLSearchParams(providerCalls[0].options.body);

      assert.equal(tokenForm.get("client_id"), process.env.DISCORD_CLIENT_ID);
      assert.equal(
        tokenForm.get("client_secret"),
        process.env.DISCORD_CLIENT_SECRET,
      );

      assert.equal(tokenForm.get("code"), "test-authorization-code");
      assert.equal(tokenForm.get("grant_type"), "authorization_code");
      assert.equal(
        tokenForm.get("redirect_uri"),
        process.env.DISCORD_REDIRECT_URI,
      );

      assert.equal(
        new Headers(providerCalls[1].options.headers).get("authorization"),
        `Bearer ${accessToken}`,
      );

      assert.equal(databaseCalls.length, 1);
      assert.deepEqual(databaseCalls[0], [
        { discord_id: discordProfile.id },
        {
          $set: {
            name: discordProfile.username,
            avatar: discordProfile.avatar,
          },
        },
        {
          upsert: true,
          returnDocument: "after",
          runValidators: true,
        },
      ]);

      const sessions = await allSessions();

      assert.equal(sessions[login.sessionId], undefined);
      assert.equal(Object.keys(sessions).length, 1);

      const authenticatedSession = Object.values(sessions)[0];

      assert.equal(authenticatedSession.userId, databaseUserId);
      assert.deepEqual(
        Object.keys(authenticatedSession).filter((key) => key !== "cookie"),
        ["userId"],
      );

      const visibleValues = JSON.stringify({
        sessions,
        headers: [...response.headers],
        body: await response.text(),
      });

      for (const secret of [
        accessToken,
        refreshToken,
        process.env.DISCORD_CLIENT_SECRET,
      ]) {
        assert.ok(
          !visibleValues.includes(secret),
          "Provider secrets must stay out of sessions and responses",
        );
      }
    },
  );

  it(
    "preserves the user's contact email across Discord sign-ins",
    async () => {
      const account = new User({
        discord_id: discordProfile.id,
        name: discordProfile.username,
      });

      User.findOneAndUpdate = async (_filter, update) => {
        account.set(update.$set);
        return account;
      };

      assert.equal(account.email, null);
      assert.equal((await completeLogin(await beginLogin())).status, 302);
      assert.equal(account.email, null);

      account.email = "contact@example.test";
      profileResponse = () =>
        jsonResponse({
          id: discordProfile.id,
          username: discordProfile.username,
        });

      assert.equal((await completeLogin(await beginLogin())).status, 302);
      assert.equal(account.email, "contact@example.test");

      account.email = null;
      profileResponse = () => jsonResponse(discordProfile);
      assert.equal((await completeLogin(await beginLogin())).status, 302);
      assert.equal(account.email, null);
    },
  );

  it(
    "rejects a mismatched state before contacting Discord or the database",
    async () => {
      const login = await beginLogin();
      const response = await request(
        "/auth/discord/callback?state=incorrect-state&code=test-code",
        { cookie: login.cookie },
      );

      assert.equal(response.status, 400);
      assert.equal(providerCalls.length, 0);
      assert.equal(databaseCalls.length, 0);
    },
  );

  it("rejects a state that is older than five minutes", async () => {
    const login = await beginLogin();
    await replaceSession(login.sessionId, {
      ...login.sessionData,
      discordStateCreatedAt: Date.now() - 5 * 60_000 - 1_000,
    });

    const response = await completeLogin(login);

    assert.equal(response.status, 400);
    assert.equal(providerCalls.length, 0);
    assert.equal(databaseCalls.length, 0);
  });

  it(
    "consumes a canceled authorization state so it cannot be retried",
    async () => {
      const login = await beginLogin();
      const canceled = await request(
        `/auth/discord/callback?state=${login.state}&error=access_denied`,
        { cookie: login.cookie },
      );

      assert.equal(canceled.status, 400);

      const replay = await completeLogin(login);

      assert.equal(replay.status, 400);
      assert.equal(providerCalls.length, 0);
      assert.equal(databaseCalls.length, 0);
    },
  );

  it(
    "rejects a callback with a valid state but no authorization code",
    async () => {
      const login = await beginLogin();
      const response = await request(
        `/auth/discord/callback?state=${login.state}`,
        { cookie: login.cookie },
      );

      assert.equal(response.status, 400);
      assert.equal(providerCalls.length, 0);
      assert.equal(databaseCalls.length, 0);
    },
  );

  it("rejects state replay after a successful login", async () => {
    const login = await beginLogin();
    const response = await completeLogin(login);

    assert.equal(response.status, 302);

    const replay = await request(
      `/auth/discord/callback?state=${login.state}&code=test-authorization-code`,
      { cookie: cookieFrom(response) },
    );

    assert.equal(replay.status, 400);
    assert.equal(providerCalls.length, 2);
    assert.equal(databaseCalls.length, 1);
  });

  it(
    "returns 502 for rejected, malformed or unreachable token responses",
    async () => {
      const failures = [
        ["HTTP rejection", () => jsonResponse({ error: "invalid_grant" }, 401)],
        ["incomplete JSON", () => new Response('{"access_token":')],
        [
          "network failure",
          () => {
            throw new Error("Synthetic provider failure");
          },
        ],
      ];

      for (const [label, reply] of failures) {
        tokenResponse = reply;
        providerCalls.length = 0;
        const login = await beginLogin();
        const response = await completeLogin(login);

        assert.equal(response.status, 502, label);
        assert.equal(providerCalls.length, 1);
        assert.equal(databaseCalls.length, 0);

        const replay = await completeLogin(login);

        assert.equal(replay.status, 400);
        assert.equal(providerCalls.length, 1);
      }
    },
  );

  it(
    "does not write a user when Discord rejects the profile request",
    async () => {
      profileResponse = () =>
        jsonResponse({ message: "401: Unauthorized" }, 401);

      const login = await beginLogin();
      const response = await completeLogin(login);

      assert.equal(response.status, 502);
      assert.equal(databaseCalls.length, 0);
      assert.equal(providerCalls.length, 2);
    },
  );

  it(
    "returns 500 and creates no authenticated session when the user save fails",
    async () => {
      User.findOneAndUpdate = async () => {
        throw new Error("Synthetic database failure");
      };

      const login = await beginLogin();
      const response = await completeLogin(login);

      assert.equal(response.status, 500);

      const sessions = await allSessions();

      assert.ok(
        Object.values(sessions).every((value) => value.userId === undefined),
      );

      const body = await response.text();

      assert.ok(!body.includes(accessToken));
      assert.ok(!body.includes(refreshToken));
    },
  );

  it(
    "destroys the logging-out session and cookie while leaving another " +
      "session intact",
    async () => {
      const login = await beginLogin();
      const authenticated = await completeLogin(login);

      assert.equal(authenticated.status, 302);

      const authenticatedCookie = cookieFrom(authenticated);
      const blocked = await request("/logout", {
        method: "POST",
        cookie: authenticatedCookie,
      });

      assert.equal(blocked.status, 403);

      const otherLogin = await beginLogin();
      const beforeLogout = await allSessions();
      const authenticatedSessionId = Object.keys(beforeLogout).find(
        (id) => beforeLogout[id].userId === databaseUserId,
      );

      assert.ok(authenticatedSessionId);

      const csrfToken = beforeLogout[authenticatedSessionId].csrfToken;
      const response = await request("/logout", {
        method: "POST",
        cookie: authenticatedCookie,
        body: new URLSearchParams({ _csrf: csrfToken }),
      });

      assert.equal(response.status, 302);
      assert.equal(response.headers.get("location"), "/login");

      const deletedCookie = response.headers
        .getSetCookie()
        .find((cookie) => cookie.startsWith("projectku.sid="));

      assert.ok(deletedCookie);
      assert.match(deletedCookie, /^projectku\.sid=;/);
      assert.ok(
        /Expires=Thu, 01 Jan 1970|Max-Age=0/i.test(deletedCookie),
        "The logout cookie must expire",
      );

      const sessions = await allSessions();

      assert.equal(sessions[authenticatedSessionId], undefined);
      assert.deepEqual(
        sessions[otherLogin.sessionId],
        beforeLogout[otherLogin.sessionId],
      );

      assert.equal(Object.keys(sessions).length, 1);
    },
  );

  it(
    "returns to a pending project invite after Discord rotates the session",
    async () => {
      const token = "a".repeat(32);
      const invitation = await request(`/invite/${token}`);

      assert.equal(invitation.headers.get("location"), "/login");

      const cookie = cookieFrom(invitation);

      assert.ok(cookie);

      const start = await request("/auth/discord", { cookie });
      const state = new URL(start.headers.get("location")).searchParams.get(
        "state",
      );

      const response = await completeLogin({
        cookie,
        state,
      });

      assert.equal(response.headers.get("location"), `/invite/${token}`);

      const sessions = await allSessions();

      assert.equal(Object.keys(sessions).length, 1);

      const saved = Object.values(sessions)[0];

      assert.equal(saved.userId, databaseUserId);
      assert.equal(saved.pendingInvite, undefined);
      assert.equal(saved.discordState, undefined);
    },
  );

  it(
    "rejects a malformed invite before saving a post-login destination",
    async () => {
      const flow = await beginLogin();
      const invite = await request("/invite/invalid", { cookie: flow.cookie });
      const sessions = await allSessions();

      assert.equal(invite.status, 404);
      assert.equal(sessions[flow.sessionId].pendingInvite, undefined);

      const response = await completeLogin(flow);

      assert.equal(response.headers.get("location"), "/projects");
    },
  );

  it(
    "requires an authenticated, CSRF-protected GitHub link and unlink",
    async () => {
      for (const path of ["/auth/github", "/auth/github/logout"]) {
        const anonymous = await request(path, { method: "POST" });

        assert.equal(anonymous.status, 302);
        assert.equal(anonymous.headers.get("location"), "/login");
      }

      const cookie = cookieFrom(await completeLogin(await beginLogin()));
      for (const path of ["/auth/github", "/auth/github/logout"]) {
        assert.equal(
          (
            await request(path, {
              method: "POST",
              cookie,
            })
          ).status,
          403,
        );

        assert.equal((await request(path, { cookie })).status, 404);
      }

      assert.ok(!Object.values(await allSessions())[0].githubOAuth);
      assert.equal(providerCalls.length, 2);
    },
  );

  async function beginGithub() {
    const cookie = cookieFrom(await completeLogin(await beginLogin()));

    assert.equal((await request("/profile", { cookie })).status, 200);

    const sessions = await allSessions();
    const [id, data] = Object.entries(sessions).find(
      ([, s]) => s.userId === databaseUserId && !s.githubOAuth,
    );

    const body = new URLSearchParams({ _csrf: data.csrfToken });
    const start = await request("/auth/github", {
      method: "POST",
      cookie,
      body,
    });

    assert.equal(start.status, 303);

    const url = new URL(start.headers.get("location"));
    const state = url.searchParams.get("state");
    const sessionData = (await allSessions())[id];

    assert.match(state, /^[a-f0-9]{64}$/);
    assert.equal(url.origin, "https://github.com");
    assert.equal(url.searchParams.get("scope"), "repo");
    assert.equal(
      createHash("sha256")
        .update(sessionData.githubOAuth.verifier)
        .digest("base64url"),
      url.searchParams.get("code_challenge"),
    );

    return {
      cookie,
      id,
      body,
      sessionData,
      state,
    };
  }

  it(
    "binds PKCE to one session and shares the GitHub link across logins",
    async () => {
      const first = await beginGithub();
      const other = await beginGithub();
      const path = `/auth/github/callback?state=${first.state}&code=mock-code`;
      providerCalls.length = 0;

      assert.equal((await request(path, { cookie: other.cookie })).status, 400);
      assert.equal(providerCalls.length, 0);

      const linked = await request(path, { cookie: first.cookie });

      assert.equal(linked.status, 303);
      assert.equal(linked.headers.get("location"), "/profile?github=1");
      assert.equal(providerCalls.length, 1);
      assert.equal(
        providerCalls[0].options.body.get("code_verifier"),
        first.sessionData.githubOAuth.verifier,
      );

      const afterLink = await allSessions();

      assert.ok(databaseUser.github_access_token);
      assert.notEqual(databaseUser.github_access_token, "test-github-token");
      assert.equal(databaseUser.github_has_repo_scope, true);
      for (const session of Object.values(afterLink)) {
        assert.equal(session.githubAccessToken, undefined);
        assert.equal(session.githubHasRepoScope, undefined);
      }

      assert.equal(afterLink[first.id].githubOAuth, undefined);

      const profile = await request("/profile", { cookie: other.cookie });
      const html = await profile.text();

      assert.ok(html.includes("GitHub 연동 해제"));
      assert.ok(!html.includes("test-github-token"));
      assert.ok(!html.includes(databaseUser.github_access_token));
      assert.ok(!html.includes("비공개 저장소 권한 다시 요청"));
      assert.equal((await request(path, { cookie: first.cookie })).status, 400);
      assert.equal(providerCalls.length, 1);

      const form = await request("/project", { cookie: other.cookie });
      assert.equal(form.status, 200);
      assert.ok((await form.text()).includes("owner/private-project"));
      const headers = new Headers(providerCalls.at(-1).options.headers);
      assert.equal(headers.get("authorization"), "Bearer test-github-token");

      const logout = await request("/logout", {
        method: "POST",
        cookie: first.cookie,
        body: first.body,
      });

      assert.equal(logout.status, 302);
      const cookie = cookieFrom(await completeLogin(await beginLogin()));
      const newProfile = await request("/profile", { cookie });
      assert.ok((await newProfile.text()).includes("GitHub 연동 해제"));
      const sessions = await allSessions();
      const [, current] = Object.entries(sessions).find(([id]) => id !== other.id);
      const unlink = await request("/auth/github/logout", {
        method: "POST",
        cookie,
        body: new URLSearchParams({ _csrf: current.csrfToken }),
      });

      assert.equal(unlink.status, 303);

      assert.equal(databaseUser.github_access_token, undefined);
      assert.equal(databaseUser.github_has_repo_scope, undefined);
      const afterUnlink = await request("/profile", { cookie: other.cookie });
      assert.ok(!(await afterUnlink.text()).includes("GitHub 연동 해제"));

      const stale = `/auth/github/callback?state=${other.state}&code=old-code`;
      const staleResponse = await request(stale, { cookie: other.cookie });
      assert.ok([400, 409].includes(staleResponse.status));
      assert.equal(databaseUser.github_access_token, undefined);
    },
  );

  it("ignores a GitHub token stored only in an old session", async (t) => {
    const cookie = cookieFrom(await completeLogin(await beginLogin()));
    const [[id, session]] = Object.entries(await allSessions());
    await replaceSession(id, {
      ...session,
      githubAccessToken: "legacy-test-token",
      githubHasRepoScope: true,
    });

    const update = t.mock.fn(User.updateOne);
    User.updateOne = update;
    providerCalls.length = 0;
    const profile = await request("/profile", { cookie });
    assert.equal(profile.status, 200);
    assert.match(await profile.text(), /연동 안 됨/);
    assert.equal((await request("/project", { cookie })).status, 200);
    assert.equal(update.mock.callCount(), 0);
    assert.equal(providerCalls.length, 0);
  });

  for (const scope of [undefined, "public_repo,repo:status"]) {
    it(
      `keeps public access and offers reauthorization for scope ${scope}`,
      async () => {
        githubTokenResponse = () =>
          jsonResponse({
            access_token: "public-only-token",
            scope,
          });

        const flow = await beginGithub();
        const path = `/auth/github/callback?state=${flow.state}&code=mock-code`;
        const linked = await request(path, { cookie: flow.cookie });

        assert.equal(linked.status, 303);

        const session = (await allSessions())[flow.id];

        assert.ok(databaseUser.github_access_token);
        assert.notEqual(databaseUser.github_access_token, "public-only-token");
        assert.equal(databaseUser.github_has_repo_scope, false);

        const html = await (
          await request("/profile", { cookie: flow.cookie })
        ).text();

        assert.match(html, /<form method="post" action="\/auth\/github"/);
        assert.match(html, /비공개 저장소 권한 다시 요청/);
        assert.ok(html.includes(session.csrfToken));
      },
    );
  }

  it(
    "rejects expired and canceled GitHub flows, and handles token errors",
    async () => {
      const flow = await beginGithub();
      const path = `/auth/github/callback?state=${flow.state}&code=test`;
      await replaceSession(flow.id, {
        ...flow.sessionData,
        githubOAuth: {
          ...flow.sessionData.githubOAuth,
          createdAt: Date.now() - 360_000,
        },
      });

      providerCalls.length = 0;

      assert.equal((await request(path, { cookie: flow.cookie })).status, 400);
      assert.equal(providerCalls.length, 0);

      const restart = async () => {
        const start = await request("/auth/github", {
          cookie: flow.cookie,
          method: "POST",
          body: flow.body,
        });

        const state = new URL(start.headers.get("location")).searchParams.get(
          "state",
        );

        return `/auth/github/callback?state=${state}`;
      };

      const canceled = await restart();

      assert.equal(
        (
          await request(
            canceled + "&error=access_denied",
            { cookie: flow.cookie },
          )
        ).status,
        400,
      );

      assert.equal(
        (await request(canceled + "&code=test", { cookie: flow.cookie }))
          .status,
        400,
      );

      githubTokenResponse = () =>
        jsonResponse({ error: "bad_verification_code" });

      const failed = await restart();

      assert.equal(
        (await request(failed + "&code=test", { cookie: flow.cookie })).status,
        502,
      );

      assert.equal(providerCalls.length, 1);
      assert.equal(databaseUser.github_access_token, undefined);
    },
  );
});

describe("GitHub repository data", { concurrency: false }, () => {
  const req = { session: { userId: databaseUserId } };
  let previousSecret;
  beforeEach(() => {
    previousSecret = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = sessionSecret;
    const stored = encryptGitHubToken(databaseUserId, "test-github-token");
    User.findById = (id) => ({
      select: (fields) => ({
        lean: async () => {
          assert.equal(fields, "github_access_token");
          return id === databaseUserId ? { github_access_token: stored } : null;
        },
      }),
    });
  });

  afterEach(() => {
    User.findById = originalFindUser;
    if (previousSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = previousSecret;
    globalThis.fetch = nativeFetch;
  });

  it(
    "paginates the repository list on the API origin and returns only names",
    async () => {
      let calls = 0;
      globalThis.fetch = async (url, options) => {
        calls++;

        assert.equal(url.origin, "https://api.github.com");
        assert.equal(url.pathname, "/user/repos");
        assert.equal(url.searchParams.get("page"), String(calls));
        assert.equal(
          new Headers(options.headers).get("authorization"),
          "Bearer test-github-token",
        );

        const response = jsonResponse([
          {
            full_name: `example/repo${calls}`,
            private: true,
          },
        ]);

        if (calls === 1)
          response.headers.set(
            "link",
            '<https://api.github.com/user/repos?page=2>; rel="next"',
          );

        return response;
      };

      assert.deepEqual(await getRepositories(req), [
        { full_name: "example/repo1" },
        { full_name: "example/repo2" },
      ]);

      assert.equal(calls, 2);
    },
  );

  it(
    "handles missing accounts, inaccessible repositories and empty " +
      "commit authors",
    async () => {
      let calls = 0;
      globalThis.fetch = async () => {
        calls++;
        return jsonResponse({ message: "private provider response" }, 404);
      };

      assert.deepEqual(await getRepositories({ session: {} }), []);
      const other = { session: { userId: "507f1f77bcf86cd799439012" } };
      assert.deepEqual(await getRepositories(other), []);
      assert.deepEqual(await getBranches(req, ""), []);

      await assert.rejects(getBranches(req, "bad/name/extra"), { status: 400 });

      assert.equal(calls, 0);

      await assert.rejects(
        getBranches(req, "example/repo"),
        (err) =>
          err instanceof GitHubApiError &&
          err.status === 404 &&
          !err.message.includes("private provider response"),
      );

      const sha = "a".repeat(40);
      globalThis.fetch = async (url) => {
        assert.equal(url.searchParams.get("sha"), "feature/한글");
        return jsonResponse([
          {
            sha,
            author: null,
            commit: {
              message: "subject\nbody",
              author: { email: "private@example.test" },
            },
          },
        ]);
      };

      assert.deepEqual(await getCommits(req, "example/repo", "feature/한글"), [
        {
          sha,
          commit: { message: "subject" },
          author: null,
        },
      ]);
    },
  );
});
