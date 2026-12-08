import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import mongoose from "mongoose";
import { authRouter } from "../dist/routers/auth_router.js";
import User from "../dist/models/user_model.js";

const nativeFetch = globalThis.fetch;
const originalUpsert = User.findOneAndUpdate;
const environmentKeys = [
  "DISCORD_CLIENT_ID",
  "DISCORD_CLIENT_SECRET",
  "DISCORD_REDIRECT_URI",
  "SESSION_COOKIE_NAME",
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
  return request(
    `/auth/discord/callback?state=${login.state}&code=test-authorization-code`,
    { cookie: login.cookie },
  );
}

describe("Discord authentication", { concurrency: false }, () => {
  beforeEach(async () => {
    previousEnvironment = Object.fromEntries(
      environmentKeys.map((key) => [key, process.env[key]]),
    );
    process.env.DISCORD_CLIENT_ID = "test-discord-client-id";
    process.env.DISCORD_CLIENT_SECRET = "test-discord-client-secret";
    process.env.DISCORD_REDIRECT_URI =
      "http://localhost:3000/auth/discord/callback";
    process.env.SESSION_COOKIE_NAME = "projectku.sid";

    providerCalls = [];
    databaseCalls = [];
    tokenResponse = () =>
      jsonResponse({
        access_token: accessToken,
        refresh_token: refreshToken,
        token_type: "Bearer",
      });
    profileResponse = () => jsonResponse(discordProfile);

    // Only the two expected provider requests are mocked. Any other fetch made
    // by production code fails instead of reaching an external service.
    globalThis.fetch = async (input, options = {}) => {
      const url = String(input instanceof Request ? input.url : input);
      providerCalls.push({ url, options });
      if (url === "https://discord.com/api/oauth2/token") {
        return tokenResponse(input, options);
      }
      if (url === "https://discord.com/api/v10/users/@me") {
        return profileResponse(input, options);
      }
      throw new Error(`Unexpected network request in authentication test: ${url}`);
    };
    User.findOneAndUpdate = async (...arguments_) => {
      databaseCalls.push(arguments_);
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
    app.use(
      session({
        name: "projectku.sid",
        secret: "isolated-auth-test-session-secret",
        store,
        resave: false,
        saveUninitialized: false,
        cookie: { httpOnly: true, sameSite: "lax" },
      }),
    );
    app.use(authRouter);
    server = await new Promise((resolve, reject) => {
      const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
      listener.once("error", reject);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  afterEach(async () => {
    globalThis.fetch = nativeFetch;
    User.findOneAndUpdate = originalUpsert;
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

  it("redirects to Discord with identify scope and a saved random state", async () => {
    const login = await beginLogin();
    assert.equal(login.authorization.origin, "https://discord.com");
    assert.equal(login.authorization.pathname, "/oauth2/authorize");
    assert.equal(
      login.authorization.searchParams.get("client_id"),
      process.env.DISCORD_CLIENT_ID,
    );
    assert.equal(login.authorization.searchParams.get("response_type"), "code");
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
    assert.ok(!login.authorization.href.includes(process.env.DISCORD_CLIENT_SECRET));
  });

  it("returns 503 when Discord configuration is incomplete", async () => {
    for (const key of environmentKeys.filter((key) => key.startsWith("DISCORD_"))) {
      const savedValue = process.env[key];
      delete process.env[key];
      const response = await request("/auth/discord");
      assert.equal(response.status, 503, `Missing ${key}`);
      process.env[key] = savedValue;
    }
    assert.equal(providerCalls.length, 0);
    assert.equal(databaseCalls.length, 0);
  });

  it("shows a retry page for browser requests while keeping JSON errors for API clients", async () => {
    delete process.env.DISCORD_CLIENT_ID;
    const browser = await request("/auth/discord", { headers: { accept: "text/html" } });
    assert.equal(browser.status, 503);
    assert.match(browser.headers.get("content-type"), /text\/html/);
    assert.equal(browser.headers.get("cache-control"), "no-store");
    const html = await browser.text();
    assert.ok(html.includes("로그인을 완료하지 못했습니다"));
    assert.ok(html.includes('href="/auth/discord"'));
    const api = await request("/auth/discord", { headers: { accept: "application/json" } });
    assert.equal(api.status, 503);
    assert.deepEqual(await api.json(), { error: "Discord 로그인 설정을 확인해주세요." });
    assert.equal(providerCalls.length, 0);
  });

  it("renders canceled and expired browser logins without exposing or reusing the old state", async () => {
    for (const reason of ["canceled", "expired"]) {
      const login = await beginLogin();
      if (reason === "expired") {
        await replaceSession(login.sessionId, { ...login.sessionData, discordStateCreatedAt: Date.now() - 6 * 60_000 });
      }
      const response = await request(`/auth/discord/callback?state=${login.state}&${reason === "canceled" ? "error=access_denied" : "code=test-code"}`,
        { cookie: login.cookie, headers: { accept: "text/html" } });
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
  });

  it("lets a browser restart login after a provider failure without leaking response details", async () => {
    tokenResponse = () => jsonResponse({ error: "private-provider-detail", access_token: accessToken }, 401);
    const login = await beginLogin();
    const response = await request(`/auth/discord/callback?state=${login.state}&code=test-code`,
      { cookie: login.cookie, headers: { accept: "text/html" } });
    const html = await response.text();
    assert.equal(response.status, 502);
    assert.ok(html.includes('href="/auth/discord"'));
    for (const value of ["private-provider-detail", accessToken, login.state]) assert.ok(!html.includes(value));
    const retry = await request("/auth/discord", { cookie: login.cookie, headers: { accept: "text/html" } });
    assert.equal(retry.status, 302);
    assert.notEqual(new URL(retry.headers.get("location")).searchParams.get("state"), login.state);
  });

  it("upserts the Discord user, rotates the session ID and retains only the local user ID", async () => {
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
    assert.equal(tokenForm.get("client_secret"), process.env.DISCORD_CLIENT_SECRET);
    assert.equal(tokenForm.get("code"), "test-authorization-code");
    assert.equal(tokenForm.get("grant_type"), "authorization_code");
    assert.equal(tokenForm.get("redirect_uri"), process.env.DISCORD_REDIRECT_URI);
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
          email: discordProfile.email,
        },
      },
      { upsert: true, returnDocument: "after", runValidators: true },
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
    for (const secret of [accessToken, refreshToken, process.env.DISCORD_CLIENT_SECRET]) {
      assert.ok(!visibleValues.includes(secret), "Provider secrets must stay out of sessions and responses");
    }
  });

  it("rejects a mismatched state before contacting Discord or the database", async () => {
    const login = await beginLogin();
    const response = await request(
      "/auth/discord/callback?state=incorrect-state&code=test-code",
      { cookie: login.cookie },
    );
    assert.equal(response.status, 400);
    assert.equal(providerCalls.length, 0);
    assert.equal(databaseCalls.length, 0);
  });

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

  it("consumes a canceled authorization state so it cannot be retried", async () => {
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
  });

  it("rejects a callback with a valid state but no authorization code", async () => {
    const login = await beginLogin();
    const response = await request(`/auth/discord/callback?state=${login.state}`, {
      cookie: login.cookie,
    });
    assert.equal(response.status, 400);
    assert.equal(providerCalls.length, 0);
    assert.equal(databaseCalls.length, 0);
  });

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

  it("returns 502 for rejected, malformed or unreachable token responses", async () => {
    const failures = [
      ["HTTP rejection", () => jsonResponse({ error: "invalid_grant" }, 401)],
      ["missing access token", () => jsonResponse({ token_type: "Bearer" })],
      ["network failure", () => { throw new Error("Synthetic provider failure"); }],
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
  });

  it("rejects an invalid Discord profile without writing a database user", async () => {
    profileResponse = () => jsonResponse({ ...discordProfile, id: "not-a-discord-id" });
    const login = await beginLogin();
    const response = await completeLogin(login);
    assert.equal(response.status, 502);
    assert.equal(databaseCalls.length, 0);
    assert.equal(providerCalls.length, 2);
  });

  it("returns 500 and creates no authenticated session when the user save fails", async () => {
    User.findOneAndUpdate = async () => {
      throw new Error("Synthetic database failure");
    };
    const login = await beginLogin();
    const response = await completeLogin(login);
    assert.equal(response.status, 500);
    const sessions = await allSessions();
    assert.ok(Object.values(sessions).every((value) => value.userId === undefined));
    const body = await response.text();
    assert.ok(!body.includes(accessToken));
    assert.ok(!body.includes(refreshToken));
  });

  it("destroys the logging-out session and cookie while leaving another session intact", async () => {
    const login = await beginLogin();
    const authenticated = await completeLogin(login);
    assert.equal(authenticated.status, 302);
    const authenticatedCookie = cookieFrom(authenticated);
    const otherLogin = await beginLogin();
    const beforeLogout = await allSessions();
    const authenticatedSessionId = Object.keys(beforeLogout).find(
      (id) => beforeLogout[id].userId === databaseUserId,
    );
    assert.ok(authenticatedSessionId);

    const response = await request("/logout", {
      method: "POST",
      cookie: authenticatedCookie,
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
    assert.deepEqual(sessions[otherLogin.sessionId], beforeLogout[otherLogin.sessionId]);
    assert.equal(Object.keys(sessions).length, 1);
  });
});
