import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import taskRouter from "../dist/routers/task_router.js";
import User from "../dist/models/user_model.js";
import Project from "../dist/models/project_model.js";
import Task from "../dist/models/task_model.js";

const alice = "507f1f77bcf86cd799439011";
const bob = "507f1f77bcf86cd799439012";
const projectId = "507f1f77bcf86cd799439013";
const taskId = "507f1f77bcf86cd799439014";
const sha = "1".repeat(40);
const csrf = "task-test-csrf";
let project, tasks, server, baseUrl, writes, providerCalls;
let restore;
const realFetch = globalThis.fetch;
const dbSession = {};

function mock(object, name, fn) {
  const original = object[name];
  restore.push(() => { object[name] = original; });
  object[name] = fn;
}

function matchesProject(filter) {
  return project && String(project._id) === String(filter._id) &&
    (filter.$or ? filter.$or.some(part => part.owner_id === project.owner_id
      || (project.members || []).includes(part.members)) : String(project.owner_id) === String(filter.owner_id));
}

function seed() {
  const task = {
    _id: taskId, project_id: projectId, title: "Original task", is_done: false,
    deadline: new Date("2026-12-09T09:30:00+09:00"), commits: [], __v: 0,
  };
  tasks.set(taskId, task);
  return task;
}

async function request(path, { cookie, form, ...options } = {}) {
  const headers = { ...options.headers, ...(cookie ? { cookie } : {}) };
  const body = form ? new URLSearchParams(form) : options.body;
  return realFetch(baseUrl + path, {
    ...options, headers, body, redirect: "manual",
  });
}

async function login(id) {
  const res = await request("/__login/" + id);
  return res.headers.getSetCookie()[0].split(";", 1)[0];
}

describe("Task HTTP routes", () => {
  beforeEach(async () => {
    restore = [];
    writes = 0;
    providerCalls = 0;
    project = { _id: projectId, owner_id: alice, git_repo: "team/example" };
    tasks = new Map();
    mock(User, "findById", (id) => ({
      select: () => ({ lean: async () => ({ _id: id, name: id }) }),
    }));
    mock(Project, "findOne", async (filter) =>
      matchesProject(filter) ? project : null);
    mock(Project.db, "transaction", (callback) => callback(dbSession));
    mock(Project, "findOneAndUpdate", async (filter, update, options) => {
      assert.equal(options.session, dbSession);
      assert.equal(update.$inc.__v, 1);
      return matchesProject(filter) ? project : null;
    });
    mock(Task, "create", async ([values], options) => {
      assert.equal(options.session, dbSession);
      writes++;
      const task = Object.assign(seed(), values);
      return [task];
    });
    mock(Task, "find", ({ project_id }) => ({
      select: () => ({ lean: async () =>
        [...tasks.values()].filter((item) => item.project_id === project_id) }),
    }));
    mock(Task, "findById", async (id) => tasks.get(String(id)));
    mock(Task, "findOne", (filter) => ({ select: async (fields) => {
      assert.equal(fields, "+photo.data");
      const task = tasks.get(String(filter._id));
      return task?.project_id === filter.project_id ? task : null;
    } }));
    mock(Task, "findOneAndUpdate", async (filter, update, options) => {
      const task = tasks.get(String(filter._id));
      if (!task || task.project_id !== filter.project_id) return null;
      const versions = filter.__v.$in ?? [filter.__v];
      if (!versions.includes(task.__v)) return null;
      assert.equal(options.runValidators, true);
      writes++;
      Object.assign(task, update.$set);
      Object.keys(update.$unset).forEach((key) => delete task[key]);
      task.__v += update.$inc.__v;
      return task;
    });
    mock(Task, "findOneAndDelete", async (filter) => {
      const task = tasks.get(String(filter._id));
      if (!task || task.project_id !== filter.project_id) return null;
      writes++;
      tasks.delete(String(task._id));
      return task;
    });
    mock(globalThis, "fetch", async (url) => {
      providerCalls++;
      const path = new URL(url).pathname;
      if (path.endsWith("/branches")) {
        return Response.json([{ name: "main" }]);
      }
      assert.ok(path.endsWith("/commits"), path);
      return Response.json([{
        sha, commit: { message: "Fix <layout>\nbody" }, author: null,
      }]);
    });

    const app = express();
    app.set("view engine", "ejs");
    app.set("views", fileURLToPath(new URL("../views", import.meta.url)));
    app.use(express.urlencoded({ extended: false }));
    app.use(session({
      secret: "task-tests-only", resave: false, saveUninitialized: false,
    }));
    app.get("/__login/:id", (req, res) => {
      req.session.userId = req.params.id;
      req.session.csrfToken = csrf;
      req.session.githubAccessToken = "test-only";
      res.sendStatus(204);
    });
    app.use(taskRouter);
    app.use((err, req, res, next) => res.sendStatus(err.status ?? 500));
    server = await new Promise((resolve, reject) => {
      const listener = app.listen(0, "127.0.0.1", (error) =>
        error ? reject(error) : resolve(listener));
      listener.once("error", reject);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  afterEach(async () => {
    restore.reverse().forEach((fn) => fn());
    if (server) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      server = undefined;
    }
  });

  it("requires the owning project on every task route before file or GitHub access", async () => {
    seed();
    const cookie = await login(bob);
    for (const [method, path] of [
      ["GET", `/project/${projectId}/tasks`],
      ["GET", `/project/${projectId}/task`],
      ["POST", `/project/${projectId}/task`],
      ["GET", `/task/${taskId}`], ["GET", `/task/${taskId}/edit`],
      ["GET", `/task/${taskId}/photo`],
      ["POST", `/task/${taskId}?_method=PUT`],
      ["POST", `/task/${taskId}?_method=DELETE`],
    ]) {
      const response = await request(path, {
        method, cookie, ...(method === "POST" ? { form: { _csrf: csrf } } : {}),
      });
      assert.equal(response.status, 404, path);
      assert.ok(!(await response.text()).includes("Original task"), path);
    }
    assert.equal((await request(`/task/${taskId}`)).status, 302);
    assert.equal(writes, 0);
    assert.equal(providerCalls, 0);
  });

  it("requires CSRF on create, multipart update, and delete", async () => {
    const cookie = await login(alice);
    seed();
    for (const [path, body] of [
      [`/project/${projectId}/task`, new URLSearchParams({ title: "New" })],
      [`/task/${taskId}?_method=PUT`, new FormData()],
      [`/task/${taskId}?_method=DELETE`, new URLSearchParams()],
    ]) {
      const response = await request(path, { cookie, method: "POST", body });
      assert.equal(response.status, 403, path);
    }
    assert.equal(writes, 0);
  });

  it("creates, renders escaped commits, completes, edits and reopens a task", async () => {
    const cookie = await login(alice);
    const create = await request(`/project/${projectId}/task`, {
      cookie, method: "POST", form: {
        _csrf: csrf, title: " Initial ", deadline: "2026-12-09T09:30",
      },
    });
    assert.equal(create.status, 303);
    const task = tasks.get(taskId);
    assert.equal(task.title, "Initial");
    assert.equal(task.deadline.toISOString(), "2026-12-09T00:30:00.000Z");
    for (const path of [create.headers.get("location"), `/task/${taskId}`]) {
      assert.equal((await request(path, { cookie })).status, 200);
    }
    const form = await request(`/task/${taskId}/edit?branch=main`, { cookie });
    assert.equal(form.status, 200);
    const page = await form.text();
    assert.ok(page.includes("Fix &lt;layout&gt;"));
    assert.ok(page.includes(sha));

    const finish = new FormData();
    for (const [key, value] of Object.entries({
      _csrf: csrf, version: "0", title: "Done", memo: "memo", status: "done",
      editCommits: "1", commits: sha, branch: "main",
    })) finish.set(key, value);
    const response = await request(`/task/${taskId}?_method=PUT`, {
      cookie, method: "POST", body: finish,
    });
    assert.equal(response.status, 303);
    assert.equal(task.title, "Done");
    assert.ok(task.is_done && task.complete_date instanceof Date);
    assert.deepEqual(task.commits, [sha + ": Fix <layout>"]);
    const completedAt = task.complete_date;
    const edit = (form) => request(`/task/${taskId}`, {
      cookie, method: "PUT", form: { _csrf: csrf, ...form },
    });
    assert.equal((await edit({ version: "0" })).status, 409);
    assert.equal((await edit({ version: "1", memo: "edit" })).status, 303);
    assert.equal(task.complete_date, completedAt);
    assert.equal(task.photo_url, undefined);
    assert.deepEqual(task.commits, [sha + ": Fix <layout>"]);
    assert.equal((await edit({ version: "2", status: "pending" })).status, 303);
    assert.equal(task.is_done, false);
    assert.equal(task.complete_date, undefined);
    const deleted = await request(`/task/${taskId}?_method=DELETE`, {
      cookie, method: "POST", form: { _csrf: csrf },
    });
    assert.equal(deleted.status, 303);
    assert.equal(tasks.size, 0);
  });

  it("renders Bootstrap commit rows for both full pages and branch changes", async () => {
    const cookie = await login(alice);
    const task = seed();
    const saved = "2".repeat(40);
    task.commits = [saved + ": Stored change"];
    const url = `/task/${taskId}/edit?branch=main`;
    const page = await (await request(url, { cookie })).text();
    assert.match(page, /id="branch" form="branch-query"/);
    assert.match(page, /class="spinner-border" role="status"/);
    assert.match(page, /for="saved-0">2222222: Stored change/);

    const response = await request(url, {
      cookie, headers: { "X-Requested-With": "XMLHttpRequest" },
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("vary"), /X-Requested-With/i);
    const partial = await response.text();
    assert.ok(!partial.includes("<form"));
    assert.ok(partial.includes('<ul id="commits" class="list-group"'));
    assert.ok(partial.includes('<li class="font-monospace list-group-item">'));
    assert.ok(partial.includes(`id="commit-${sha}" value="${sha}"`));
    assert.ok(partial.includes(`for="commit-${sha}">1111111: Fix &lt;layout&gt;</label>`));

    task.commits.push(sha + ": Already saved");
    const empty = await request(url, {
      cookie, headers: { "X-Requested-With": "XMLHttpRequest" },
    });
    assert.match(await empty.text(), /추가할 커밋이 없습니다/);
  });

  it("keeps a verified attachment through edits and serves it only to its owner", async () => {
    const cookie = await login(alice);
    const task = seed();
    const image = Buffer.from(
      "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64",
    );
    const photo = new FormData();
    photo.set("_csrf", csrf);
    photo.set("photo", new Blob([image], { type: "image/gif" }), "sample.gif");
    const save = await request(`/task/${taskId}?_method=PUT`, {
      cookie, method: "POST", body: photo,
    });
    assert.equal(save.status, 303);
    assert.equal(task.photo.contentType, "image/gif");
    assert.equal(task.is_done, false);
    const edit = await request(`/task/${taskId}`, {
      cookie, method: "PUT", form: { _csrf: csrf, version: "1", memo: "edit" },
    });
    assert.equal(edit.status, 303);
    assert.equal(task.is_done, false);
    assert.equal(task.complete_date, undefined);
    const response = await request(`/task/${taskId}/photo`, { cookie });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/gif");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), image);
    const denied = await request(`/task/${taskId}/photo`, {
      cookie: await login(bob),
    });
    assert.equal(denied.status, 404);
  });

  it("rejects invalid fields, unlisted commits and invalid IDs without a write", async () => {
    const cookie = await login(alice);
    seed();
    for (const form of [
      { title: " " }, { deadline: "2026-02-30T09:00" },
      { memo: "a".repeat(501) }, { status: "other" },
      { commits: "2".repeat(40), branch: "main" },
    ]) {
      assert.equal((await request(`/task/${taskId}`, {
        method: "PUT", cookie, form: { _csrf: csrf, ...form },
      })).status, 400);
    }
    assert.equal((await request("/task/invalid", { cookie })).status, 404);
    assert.equal((await request("/project/invalid/task", { cookie })).status, 404);
    assert.equal(writes, 0);
  });
});
