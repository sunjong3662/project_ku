import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import mongoose from "mongoose";
import { projectRouter } from "../dist/routers/project_router.js";
import Project from "../dist/models/project_model.js";
import Task from "../dist/models/task_model.js";
import User from "../dist/models/user_model.js";
import Scrum from "../dist/models/scrum_model.js";

const userA = "507f1f77bcf86cd799439011";
const userB = "507f1f77bcf86cd799439012";
const missingUser = "507f1f77bcf86cd799439013";
const methods = ["find", "findOne", "create", "findOneAndUpdate", "findOneAndDelete"];
const originalMethods = Object.fromEntries(methods.map((method) => [method, Project[method]]));
const originalFindTasks = Task.find;
const originalDeleteTasks = Task.deleteMany;
const originalDeleteScrums = Scrum.deleteMany;
const originalTransaction = Project.db.transaction;
let taskRows;
const originalFindUser = User.findById;
let server, baseUrl, store, records, calls, failingMethod;

function matching(filter) {
  const matches = (record, query) => Object.entries(query).every(([key, value]) =>
    key === "$or" ? value.some(part => matches(record, part))
      : Array.isArray(record[key]) ? record[key].some(item => String(item) === String(value))
      : String(record[key]) === String(value));
  return [...records.values()].filter(record => matches(record, filter));
}

function recordCall(method, filter) {
  calls.push({ method, filter });
  if (method === failingMethod) throw new Error("synthetic-private-database-detail");
}

function seed(owner = userA, title = "Owner project", createdAt = new Date()) {
  const record = {
    _id: new mongoose.Types.ObjectId(),
    owner_id: new mongoose.Types.ObjectId(owner),
    title,
    description: "Project description",
    git_repo_url: "https://github.com/example/project",
    created_at: createdAt,
    updated_at: createdAt,
  };
  records.set(String(record._id), record);
  return record;
}

async function request(path, { cookie, form, json, ...options } = {}) {
  const headers = { ...options.headers, ...(cookie ? { cookie } : {}) };
  let body;
  if (form !== undefined) {
    body = new URLSearchParams(form);
    headers["content-type"] = "application/x-www-form-urlencoded";
  }
  if (json !== undefined) {
    body = JSON.stringify(json);
    headers["content-type"] = "application/json";
  }
  return fetch(`${baseUrl}${path}`, { ...options, headers, body, redirect: "manual" });
}

async function login(userId = userA) {
  const response = await request("/__test/login", { method: "POST", json: { userId } });
  assert.equal(response.status, 204);
  return response.headers.getSetCookie().find((value) => value.startsWith("projectku.test.sid="))?.split(";", 1)[0];
}

async function authenticated(userId = userA) {
  const cookie = await login(userId);
  const response = await request("/project", { cookie });
  assert.equal(response.status, 200);
  const html = await response.text();
  const input = [...html.matchAll(/<input\b[^>]*>/gi)].map(([value]) => value)
    .find((value) => /\bname=["']_csrf["']/i.test(value));
  const csrf = input?.match(/\bvalue=["']([^"']+)["']/i)?.[1];
  assert.match(csrf ?? "", /^[a-f0-9]{64}$/);
  return { cookie, csrf };
}

async function create(auth, values = {}) {
  const response = await request("/project", {
    cookie: auth.cookie, method: "POST",
    form: { _csrf: auth.csrf, title: "New project", description: "", git_repo_url: "", ...values },
  });
  assert.equal(response.status, 303);
  const location = response.headers.get("location");
  assert.match(location, /^\/project\/[a-f0-9]{24}\?created=1$/);
  return { response, location, id: location.match(/\/project\/([a-f0-9]{24})/)[1] };
}

describe("Project CRUD", { concurrency: false }, () => {
  beforeEach(async () => {
    records = new Map(); calls = []; failingMethod = undefined;
    User.findById = (id) => ({ select: () => ({ lean: async () =>
      [userA, userB].includes(String(id))
        ? { _id: new mongoose.Types.ObjectId(id), name: String(id) === userA ? "User A" : "User B", discord_id: "123456789012345678", avatar: null }
        : null,
    }) });
    Project.find = (filter) => ({ sort: (order) => ({ lean: async () => {
      recordCall("find", filter);
      return matching(filter).sort((left, right) => (left.created_at - right.created_at) * order.created_at);
    } }) });
    Project.findOne = (filter) => ({ lean: async () => {
      recordCall("findOne", filter);
      return matching(filter)[0] ?? null;
    } });
    Project.create = async (values) => {
      recordCall("create", values);
      await new Project(values).validate();
      const record = { ...seed(String(values.owner_id), values.title), ...values };
      records.set(String(record._id), record);
      return record;
    };
    Project.findOneAndUpdate = async (filter, update) => {
      recordCall("findOneAndUpdate", filter);
      const record = matching(filter)[0];
      if (!record) return null;
      Object.assign(record, update.$set, { updated_at: new Date() });
      return record;
    };
    Project.findOneAndDelete = async (filter) => {
      recordCall("findOneAndDelete", filter);
      const record = matching(filter)[0];
      if (record) records.delete(String(record._id));
      return record ?? null;
    };

    taskRows = new Map();
    Scrum.deleteMany = async () => ({ deletedCount: 0 });
    Task.find = (filter) => ({ select: () => ({ sort: () => ({ lean: async () =>
      [...taskRows.values()].filter(task => String(task.project_id) === String(filter.project_id)),
    }) }) });
    Project.db.transaction = async (operation) => {
      const before = new Map(records);
      try {
        return await operation({ testTransaction: true });
      } catch (error) {
        records = before;
        throw error;
      }
    };
    Task.deleteMany = async (filter, { session }) => {
      assert.ok(session.testTransaction);
      recordCall("deleteTasks", filter);
      for (const [key, task] of taskRows) {
        if (String(task.project_id) === String(filter.project_id)) taskRows.delete(key);
      }
    };

    store = new session.MemoryStore();
    const app = express();
    app.set("view engine", "ejs");
    app.set("views", fileURLToPath(new URL("../views", import.meta.url)));
    app.use(express.urlencoded({ extended: false, limit: "16kb" }));
    app.use(express.json({ limit: "16kb" }));
    app.use((req, res, next) => {
      res.locals.currentUser = null; res.locals.csrfToken = ""; next();
    });
    app.use(session({ name: "projectku.test.sid", secret: "isolated-project-test-secret", store,
      resave: false, saveUninitialized: false, cookie: { httpOnly: true, sameSite: "lax" } }));
    // This route exists only in the test harness, never in the production app.
    app.post("/__test/login", (req, res, next) => {
      req.session.userId = req.body.userId;
      req.session.save((error) => error ? next(error) : res.sendStatus(204));
    });
    app.use(projectRouter);
    app.use((err, req, res, next) => {
      res.status(500).render("error", { title: "Error", statusCode: 500, message: "Request failed" });
    });
    server = await new Promise((resolve, reject) => {
      const listener = app.listen(0, "127.0.0.1", error => error ? reject(error) : resolve(listener));
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  afterEach(async () => {
    for (const method of methods) Project[method] = originalMethods[method];
    Task.find = originalFindTasks;
    Task.deleteMany = originalDeleteTasks;
    Scrum.deleteMany = originalDeleteScrums;
    Project.db.transaction = originalTransaction;
    User.findById = originalFindUser;
    if (server) {
      server.closeAllConnections();
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      server = undefined;
    }
    store.clear();
  });

  it("redirects every anonymous project route before any database project access", async () => {
    const id = String(seed()._id);
    for (const [method, path] of [["GET", "/projects"], ["GET", "/project"], ["GET", `/project/${id}`],
      ["GET", `/project/${id}/edit`], ["POST", "/project"], ["PUT", `/project/${id}`], ["DELETE", `/project/${id}`]]) {
      const response = await request(path, { method });
      assert.equal(response.status, 302, `${method} ${path}`);
      assert.equal(response.headers.get("location"), "/login");
    }
    assert.equal(calls.length, 0);
    assert.equal(records.size, 1);
  });

  it("rejects malformed and removed users instead of preserving a logged-in session", async () => {
    for (const userId of ["not-an-object-id", missingUser]) {
      const cookie = await login(userId);
      const response = await request("/projects", { cookie });
      assert.equal(response.status, 302);
      assert.equal(response.headers.get("location"), "/login");
      const sessions = await new Promise((resolve, reject) => store.all((error, value) => error ? reject(error) : resolve(value)));
      assert.ok(Object.values(sessions).every((value) => value.userId !== userId));
    }
    assert.equal(calls.length, 0);
  });

  it("lists only the current owner's projects, newest first, and handles an empty list", async () => {
    const auth = await authenticated();
    assert.equal((await request("/projects", { cookie: auth.cookie })).status, 200);
    seed(userA, "OLDER_OWN_PROJECT", new Date("2025-01-01"));
    seed(userA, "NEWER_OWN_PROJECT", new Date("2026-01-01"));
    seed(userB, "PRIVATE_OTHER_PROJECT");
    const response = await request("/projects", { cookie: auth.cookie });
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.ok(html.includes("OLDER_OWN_PROJECT") && html.includes("NEWER_OWN_PROJECT"));
    assert.ok(html.indexOf("NEWER_OWN_PROJECT") < html.indexOf("OLDER_OWN_PROJECT"));
    assert.ok(!html.includes("PRIVATE_OTHER_PROJECT"));
  });

  it("renders only validated Discord avatars beside the current user's name", async () => {
    const auth = await authenticated();
    const profile = { _id: new mongoose.Types.ObjectId(userA), name: "User A",
      discord_id: "123456789012345678", avatar: "a_1269e74af4df7417b13759eae50c83dc" };
    User.findById = () => ({ select: () => ({ lean: async () => profile }) });
    const animated = await (await request("/projects", { cookie: auth.cookie })).text();
    assert.ok(animated.includes('src="https://cdn.discordapp.com/avatars/123456789012345678/a_1269e74af4df7417b13759eae50c83dc.gif?size=64"'));
    assert.ok(animated.includes('width="28" height="28"'));
    assert.ok(animated.includes('referrerpolicy="no-referrer"'));
    assert.ok(animated.includes("User A님"));
    assert.match(animated, /<button[^>]+id="accountMenuButton"[^>]+data-bs-toggle="menu"[^>]+aria-expanded="false"/);
    const menu = animated.match(/<form action="\/logout" method="post" class="menu ku-account-menu"[^>]*>([\s\S]*?)<\/form>/)?.[1];
    assert.ok(menu);
    assert.match(menu, /<a[^>]+href="\/profile"[^>]*>내 프로필<\/a>/);
    assert.ok(menu.includes(`name="_csrf" value="${auth.csrf}"`));
    assert.match(menu, /<button[^>]+type="submit"[^>]*>로그아웃<\/button>/);

    profile.avatar = "https://example.invalid/avatar.php";
    const rejected = await (await request("/projects", { cookie: auth.cookie })).text();
    assert.ok(!rejected.includes("example.invalid"));
    assert.ok(!rejected.includes("data-profile-avatar"));
    assert.ok(rejected.includes("ku-avatar-fallback"));
  });

  it("shows progress from the project's tasks and handles an empty task list", async () => {
    const auth = await authenticated();
    const project = seed(userA, "Progress project");
    const url = `/project/${project._id}`;
    const empty = await (await request(url, { cookie: auth.cookie })).text();
    assert.ok(empty.includes("아직 등록된 작업이 없습니다."));
    assert.ok(!empty.includes('role="progressbar"'));

    const first = { _id: new mongoose.Types.ObjectId(), project_id: project._id,
      title: "First task", deadline: new Date("2026-12-09"), is_done: true,
      complete_date: new Date("2026-12-08") };
    const second = { ...first, _id: new mongoose.Types.ObjectId(), title: "Second task", is_done: false };
    taskRows.set("first", first);
    taskRows.set("second", second);
    taskRows.set("unrelated", { ...first, _id: new mongoose.Types.ObjectId(), project_id: new mongoose.Types.ObjectId() });
    const half = await (await request(url, { cookie: auth.cookie })).text();
    assert.match(half, /role="progressbar"[^>]+aria-valuenow="50"/);
    assert.ok(half.includes("First task") && half.includes("Second task"));
    second.is_done = true;
    const complete = await (await request(url, { cookie: auth.cookie })).text();
    assert.match(complete, /role="progressbar"[^>]+aria-valuenow="100"/);
  });

  it("creates, reads, edits and deletes one project through real HTTP routes", async () => {
    const auth = await authenticated();
    const { id, location } = await create(auth, { title: "  First project  ", description: "  First description  " });
    assert.equal(records.get(id).title, "First project");
    assert.equal(records.get(id).description, "First description");
    assert.equal(String(records.get(id).owner_id), userA);
    taskRows.set("own", { _id: new mongoose.Types.ObjectId(), project_id: id, title: "My task", deadline: new Date() });
    taskRows.set("other", { project_id: seed(userB)._id });
    const detail = await request(location, { cookie: auth.cookie });
    assert.equal(detail.status, 200);
    assert.ok((await detail.text()).includes("First project"));
    assert.equal((await request(`/project/${id}/edit`, { cookie: auth.cookie })).status, 200);
    const updated = await request(`/project/${id}`, { cookie: auth.cookie, method: "PUT",
      form: { _csrf: auth.csrf, title: "Updated project", description: "Updated description", git_repo_url: "https://github.com/example/repo.git" } });
    assert.equal(updated.status, 303);
    assert.equal(updated.headers.get("location"), `/project/${id}?updated=1`);
    assert.equal(records.get(id).title, "Updated project");
    const deleted = await request(`/project/${id}`, { cookie: auth.cookie, method: "DELETE", form: { _csrf: auth.csrf } });
    assert.equal(deleted.status, 303);
    assert.equal(deleted.headers.get("location"), "/projects?deleted=1");
    assert.ok(!records.has(id));
    assert.deepEqual([...taskRows.keys()], ["other"]);
    assert.equal((await request(`/project/${id}`, { cookie: auth.cookie })).status, 404);
  });

  it("searches names and descriptions literally without exposing another owner's projects", async () => {
    const auth = await authenticated();
    const first = seed(userA, "Alpha project");
    first.description = "로그인 화면 정리";
    seed(userA, "C++ (초안)");
    const privateProject = seed(userB, "PRIVATE_OTHER_PROJECT");
    privateProject.description = "only-other";

    const description = await request(`/projects?q=${encodeURIComponent("로그인")}`, { cookie: auth.cookie });
    const descriptionHtml = await description.text();
    assert.equal(description.status, 200);
    assert.ok(descriptionHtml.includes("Alpha project"));
    assert.ok(!descriptionHtml.includes("C++ (초안)"));

    const literal = await request(`/projects?q=${encodeURIComponent("c++ (초안)")}`, { cookie: auth.cookie });
    const literalHtml = await literal.text();
    assert.equal(literal.status, 200);
    assert.ok(literalHtml.includes("C++ (초안)"));
    assert.ok(literalHtml.includes("검색 결과 1개 · 전체 2개"));

    const missing = await request(`/projects?q=only-other&owner_id=${userB}`, { cookie: auth.cookie });
    const missingHtml = await missing.text();
    assert.equal(missing.status, 200);
    assert.ok(missingHtml.includes("검색한 프로젝트가 없어요."));
    assert.ok(!missingHtml.includes("PRIVATE_OTHER_PROJECT"));
    for (const call of calls.filter(call => call.method === "find")) {
      assert.deepEqual(call.filter, { $or: [{ owner_id: userA }, { members: userA }] });
    }
  });

  it("sorts by creation date or Korean title and ignores unknown sort options", async () => {
    const auth = await authenticated();
    seed(userA, "가나다 프로젝트", new Date("2026-01-01"));
    seed(userA, "라마바 프로젝트", new Date("2026-02-01"));
    const oldest = await (await request("/projects?sort=oldest", { cookie: auth.cookie })).text();
    const title = await (await request("/projects?sort=title", { cookie: auth.cookie })).text();
    const unknown = await (await request("/projects?sort=__proto__", { cookie: auth.cookie })).text();
    assert.ok(oldest.indexOf("가나다 프로젝트") < oldest.indexOf("라마바 프로젝트"));
    assert.ok(title.indexOf("가나다 프로젝트") < title.indexOf("라마바 프로젝트"));
    assert.ok(unknown.indexOf("라마바 프로젝트") < unknown.indexOf("가나다 프로젝트"));
  });

  it("paginates search results and preserves the search and sort in navigation", async () => {
    const auth = await authenticated();
    for (let index = 1; index <= 23; index++) {
      seed(userA, `ITEM_${String(index).padStart(2, "0")}`, new Date(2026, 0, index));
    }
    seed(userB, "PRIVATE_OTHER_PROJECT");
    const response = await request("/projects?q=ITEM_&sort=oldest&page=2", { cookie: auth.cookie });
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.ok(html.includes("ITEM_10") && html.includes("ITEM_18"));
    assert.ok(!html.includes("ITEM_09") && !html.includes("ITEM_19"));
    assert.ok(!html.includes("PRIVATE_OTHER_PROJECT"));
    assert.ok(html.includes("2 / 3 페이지"));
    const links = [...html.matchAll(/href="(\/projects\?[^\"]+)"/g)]
      .map((match) => new URL(match[1].replaceAll("&amp;", "&"), baseUrl));
    assert.deepEqual(links.map((url) => url.searchParams.get("page")), ["1", "3"]);
    assert.ok(links.every((url) => url.searchParams.get("q") === "ITEM_" && url.searchParams.get("sort") === "oldest"));

    for (const page of ["-1", "bad", "0"]) {
      const first = await (await request(`/projects?page=${page}`, { cookie: auth.cookie })).text();
      assert.ok(first.includes("ITEM_23") && !first.includes("ITEM_14"));
      assert.ok(first.includes("1 / 3 페이지"));
    }
    const last = await (await request("/projects?page=999", { cookie: auth.cookie })).text();
    assert.ok(last.includes("ITEM_05") && last.includes("ITEM_01"));
    assert.ok(!last.includes("ITEM_06"));
    assert.ok(last.includes("3 / 3 페이지"));
  });

  it("returns field-linked errors and retains entered values without changing the project", async () => {
    const auth = await authenticated();
    const record = seed(userA, "Keep this title");
    const response = await request(`/project/${record._id}`, { cookie: auth.cookie, method: "PUT",
      form: { _csrf: auth.csrf, title: "", description: "내용은 그대로 남기기", git_repo_url: "https://example.test/repo" } });
    const html = await response.text();
    assert.equal(response.status, 400);
    assert.match(html, /id="projectTitle"[^>]*aria-invalid="true"[^>]*aria-describedby="titleHelp titleError"/);
    assert.match(html, /id="projectRepository"[^>]*aria-invalid="true"/);
    assert.ok(html.includes('href="#projectTitle"') && html.includes('href="#projectRepository"'));
    assert.ok(html.includes("내용은 그대로 남기기"));
    assert.ok(html.includes('value="https://example.test/repo"'));
    assert.equal(records.get(String(record._id)).title, "Keep this title");
    assert.ok(!calls.some((call) => call.method === "findOneAndUpdate"));
  });

  it("hides another owner's project from detail, edit, update and delete", async () => {
    const record = seed(userA, "Owner-only title");
    const auth = await authenticated(userB);
    const id = String(record._id);
    for (const [method, path] of [["GET", `/project/${id}`], ["GET", `/project/${id}/edit`],
      ["PUT", `/project/${id}`], ["DELETE", `/project/${id}`]]) {
      const response = await request(path, { cookie: auth.cookie, method,
        ...(method === "GET" ? {} : { form: { _csrf: auth.csrf, title: "Stolen project" } }) });
      assert.equal(response.status, 404, method);
      assert.ok(!(await response.text()).includes("Owner-only title"));
    }
    assert.equal(records.get(id).title, "Owner-only title");
    assert.equal(String(records.get(id).owner_id), userA);
  });

  it("returns 404 for invalid and nonexistent project IDs on reads and writes", async () => {
    const auth = await authenticated();
    for (const id of ["invalid-id", "507f1f77bcf86cd799439099"]) {
      for (const method of ["GET", "PUT", "DELETE"]) {
        const response = await request(`/project/${id}`, { cookie: auth.cookie, method,
          ...(method === "GET" ? {} : { form: { _csrf: auth.csrf, title: "Valid title" } }) });
        assert.equal(response.status, 404, `${method} ${id}`);
      }
    }
    assert.equal(records.size, 0);
  });

  it("blocks missing, incorrect and another session's CSRF tokens before any write", async () => {
    const auth = await authenticated();
    const other = await authenticated(userB);
    const id = String(seed()._id);
    for (const token of [undefined, "wrong-token", other.csrf]) {
      for (const [method, path] of [["POST", "/project"], ["PUT", `/project/${id}`], ["DELETE", `/project/${id}`]]) {
        const response = await request(path, { cookie: auth.cookie, method,
          form: { title: "Attempted change", ...(token === undefined ? {} : { _csrf: token }) } });
        assert.equal(response.status, 403, method);
      }
    }
    assert.equal(calls.length, 0);
    assert.equal(records.get(id).title, "Owner project");
  });

  it("uses the router's form method override and accepts the CSRF header", async () => {
    const auth = await authenticated();
    const id = String(seed()._id);
    const updated = await request(`/project/${id}`, { cookie: auth.cookie, method: "POST",
      form: { _method: "PUT", _csrf: auth.csrf, title: "Form update" } });
    assert.equal(updated.status, 303);
    assert.equal(records.get(id).title, "Form update");
    const deleted = await request(`/project/${id}`, { cookie: auth.cookie, method: "POST",
      headers: { "x-csrf-token": auth.csrf }, form: { _method: "DELETE" } });
    assert.equal(deleted.status, 303);
    assert.ok(!records.has(id));
  });

  it("validates required fields, types and length without creating or changing data", async () => {
    const auth = await authenticated();
    const record = seed();
    for (const values of [{}, { title: "  " }, { title: ["array"] }, { title: { value: "object" } },
      { title: "x".repeat(101) }, { title: "Valid", description: "x".repeat(2001) },
      { title: "Valid", description: [] }, { title: "Valid", git_repo_url: [] }]) {
      const response = await request("/project", { cookie: auth.cookie, method: "POST", json: { _csrf: auth.csrf, ...values } });
      assert.equal(response.status, 400);
    }
    const invalidUpdate = await request(`/project/${record._id}`, { cookie: auth.cookie, method: "PUT",
      form: { _csrf: auth.csrf, title: "" } });
    assert.equal(invalidUpdate.status, 400);
    assert.equal(records.size, 1);
    assert.equal(record.title, "Owner project");
  });

  it("accepts length boundaries and ignores ownership, timestamps and extra body fields", async () => {
    const auth = await authenticated();
    const { id } = await create(auth, { title: "x".repeat(100), description: "y".repeat(2000),
      owner_id: userB, created_at: "1900-01-01", injected: "not-a-project-field" });
    const record = records.get(id);
    assert.equal(String(record.owner_id), userA);
    assert.ok(record.created_at instanceof Date);
    assert.equal(record.injected, undefined);
    const createdAt = record.created_at;
    const updated = await request(`/project/${id}`, { cookie: auth.cookie, method: "PUT",
      form: { _csrf: auth.csrf, title: "Still owned", owner_id: userB, created_at: "1900-01-01", injected: "bad" } });
    assert.equal(updated.status, 303);
    assert.equal(String(record.owner_id), userA);
    assert.equal(record.created_at, createdAt);
    assert.equal(record.injected, undefined);
  });

  it("accepts GitHub repository links and rejects alternate hosts, credentials and URL extras", async () => {
    const auth = await authenticated();
    for (const url of ["http://github.com/owner/repo", "https://github.com.evil.test/owner/repo",
      "https://github.com@evil.test/owner/repo", "https://name:secret@github.com/owner/repo",
      "https://github.com/owner/repo?tab=readme", "https://github.com/owner/repo#readme",
      "https://github.com/owner/repo/issues", "javascript:alert(1)", "x".repeat(301)]) {
      const response = await request("/project", { cookie: auth.cookie, method: "POST",
        form: { _csrf: auth.csrf, title: "URL validation", git_repo_url: url } });
      assert.equal(response.status, 400, url);
    }
    assert.equal(records.size, 0);
    for (const url of ["", "https://github.com/owner/repo", "https://github.com/owner/repo.git", "https://github.com/owner/repo/"]) {
      await create(auth, { git_repo_url: url });
    }
    assert.equal(records.size, 4);
  });

  it("rolls back a project deletion when removing its tasks fails", async () => {
    const auth = await authenticated();
    const { id } = await create(auth);
    failingMethod = "deleteTasks";
    const response = await request(`/project/${id}`, { cookie: auth.cookie, method: "DELETE",
      form: { _csrf: auth.csrf } });
    assert.equal(response.status, 500);
    assert.ok(records.has(id));
  });

  it("checks the project owner before returning repository commits", async () => {
    const project = seed(userA);
    const path = `/project/${project._id}/commits`;
    const other = await authenticated(userB);
    assert.equal((await request(path)).status, 302);
    assert.equal((await request(path + "?branch=main", { cookie: other.cookie })).status, 404);
    const owner = await authenticated();
    assert.equal((await request(path, { cookie: owner.cookie })).status, 400);
    const result = await request(path + "?branch=main", { cookie: owner.cookie });
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), []);
  });

  it("validates the current repo field and preserves legacy selections in edit forms", async () => {
    const auth = await authenticated();
    const project = seed();
    const html = await (await request(`/project/${project._id}/edit`, { cookie: auth.cookie })).text();
    assert.ok(html.includes('value="example/project" selected'));
    for (const repo of ["owner/..", "owner/repo/extra", "https://example.test/repo", { name: "test" }]) {
      const response = await request("/project", { cookie: auth.cookie, method: "POST",
        json: { _csrf: auth.csrf, title: "GitHub", git_repo: repo } });
      assert.equal(response.status, 400);
    }
    const { id } = await create(auth, { git_repo: "octocat/hello-world" });
    assert.equal(records.get(id).git_repo, "octocat/hello-world");
  });

  it("uses the selected repository or a manual URL and can clear the link", async () => {
    const auth = await authenticated();
    const response = await request("/project", { cookie: auth.cookie });
    const html = await response.text();
    assert.match(html, /<select[^>]*name="git_repo"/);
    assert.match(html, /<input[^>]*name="git_repo_url"/);

    const { id } = await create(auth, {
      git_repo: "team/selected", git_repo_url: "https://github.com/team/manual.git",
    });
    assert.equal(records.get(id).git_repo, "team/manual");
    const update = (values) => request(`/project/${id}`, {
      cookie: auth.cookie, method: "PUT",
      form: { _csrf: auth.csrf, title: "Updated", ...values },
    });
    assert.equal((await update({})).status, 303);
    assert.equal(records.get(id).git_repo, "team/manual");
    assert.equal((await update({ git_repo: "team/listed", git_repo_url: "" })).status, 303);
    assert.equal(records.get(id).git_repo, "team/listed");
    assert.equal((await update({ git_repo_url: "" })).status, 303);
    assert.equal(records.get(id).git_repo, "");
  });

  it("escapes stored project text and keeps database failure details out of HTML", async () => {
    const auth = await authenticated();
    const payload = '<img src=x onerror="alert(1)">';
    const { id } = await create(auth, { title: payload, description: '<script>alert("unsafe")</script>' });
    for (const path of ["/projects", `/project/${id}`, `/project/${id}/edit`]) {
      const response = await request(path, { cookie: auth.cookie });
      const html = await response.text();
      assert.equal(response.status, 200);
      assert.ok(!html.includes(payload), path);
      assert.ok(!html.includes('<script>alert("unsafe")</script>'), path);
      assert.ok(html.includes("&lt;img"), path);
    }
    for (const [method, path, failed] of [["GET", "/projects", "find"], ["GET", `/project/${id}`, "findOne"],
      ["POST", "/project", "create"], ["PUT", `/project/${id}`, "findOneAndUpdate"], ["DELETE", `/project/${id}`, "findOneAndDelete"]]) {
      failingMethod = failed;
      const response = await request(path, { cookie: auth.cookie, method,
        ...(method === "GET" ? {} : { form: { _csrf: auth.csrf, title: "Valid title" } }) });
      assert.equal(response.status, 500, failed);
      assert.ok(!(await response.text()).includes("synthetic-private-database-detail"));
    }
  });
});
