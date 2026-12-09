import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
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
const savedCommit = sha + ": Fix <layout>";
const gif = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64",
);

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
    String(project.owner_id) === String(filter.owner_id);
}

function seed(fields = {}) {
  const task = {
    _id: taskId, project_id: projectId, title: "Original task", is_done: false,
    deadline: new Date("2026-12-09T09:30:00+09:00"), commits: [], __v: 0,
    ...fields,
  };

  tasks.set(task._id, task);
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

function updateTask(cookie, fields) {
  return request(`/task/${taskId}`, {
    cookie,
    method: "PUT",
    form: { _csrf: csrf, ...fields },
  });

}

async function taskDetail(cookie) {
  const detail = await request(`/task/${taskId}`, { cookie });
  assert.equal(detail.status, 200);
  return detail.text();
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
    mock(Project.db, "transaction", callback => {
      dbSession.lockedProjectId = null;
      dbSession.checkedTaskId = null;
      return callback(dbSession);
    });

    mock(Project, "findOneAndUpdate", async (filter, update, options) => {
      assert.equal(options.session, dbSession);
      assert.equal(update.$inc.__v, 1);
      if (!matchesProject(filter)) return null;
      dbSession.lockedProjectId = project._id;
      return project;
    });
    mock(Task, "create", async ([values], options) => {
      assert.equal(options.session, dbSession);
      writes++;
      const task = Object.assign(seed(), values);
      return [task];
    });
    mock(Task, "find", ({ project_id }) => ({
      select(fields) {
        assert.ok(fields.split(" ").includes("scrum_week"));
        assert.ok(fields.split(" ").includes("completion_deadline"));
        return {
          sort(order) {
            assert.deepEqual(Object.entries(order), [
              ["scrum_week", 1], ["deadline", 1], ["_id", 1],
            ]);

            const rows = [...tasks.values()]
              .filter(task => task.project_id === project_id)
              .sort((a, b) => (a.scrum_week ?? 0) - (b.scrum_week ?? 0) ||
                a.deadline - b.deadline || a._id.localeCompare(b._id));

            return { lean: async () => rows };
          },
        };

      },
    }));
    mock(Task, "findById", async id => {
      const task = tasks.get(String(id));
      if (!task) return null;
      return {
        ...task,
        photo: task.photo && { contentType: task.photo.contentType },
        attachment: task.attachment && { filename: task.attachment.filename },
      };
    });
    mock(Task, "exists", filter => ({
      session: async session => {
        if (session) {
          assert.equal(session, dbSession);
          assert.equal(session.lockedProjectId, filter.project_id);
          session.checkedTaskId = filter._id.$ne;
        }

        const sibling = [...tasks.values()].find(task =>
          task.project_id === filter.project_id &&
          task.scrum_week === filter.scrum_week &&
          task._id !== filter._id.$ne,
        );

        return sibling ? { _id: sibling._id } : null;
      },
    }));

    mock(Task, "findOne", (filter) => ({ select: async (fields) => {
        assert.ok(["+photo.data", "+attachment.data"].includes(fields));
        const task = tasks.get(String(filter._id));
        if (task?.project_id !== filter.project_id) return null;
        return fields === "+attachment.data" ? { attachment: task.attachment }
          : { photo: task.photo, photo_url: task.photo_url };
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
    mock(Task, "findOneAndDelete", async (filter, options) => {
      const task = tasks.get(String(filter._id));
      if (!task || task.project_id !== filter.project_id) return null;
      if (task.scrum_week != null) {
        assert.equal(options.session, dbSession);
        assert.equal(options.session.checkedTaskId, task._id);
      }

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
      ["GET", `/task/${taskId}/photo`], ["GET", `/task/${taskId}/attachment`],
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

  it(
    "lists weeks in ascending order with unassigned tasks last",
    async () => {
      const cookie = await login(alice);
      const url = `/project/${projectId}/tasks`;
      const empty = await request(url, { cookie });
      assert.equal(empty.status, 200);
      assert.ok((await empty.text()).includes("아직 등록된 작업이 없습니다."));

      const unassigned = seed();
      const firstWeek = seed({
        _id: "507f1f77bcf86cd799439015",
        scrum_week: 1,
      });

      const late = seed({
        _id: "507f1f77bcf86cd799439016",
        scrum_week: 3,
        deadline: new Date("2026-12-15"),
      });

      const early = seed({
        _id: "507f1f77bcf86cd799439017",
        scrum_week: 3,
        is_done: true,
      });

      const legacy = seed({
        _id: "507f1f77bcf86cd799439018",
        scrum_week: null,
      });

      const tenthWeek = seed({
        _id: "507f1f77bcf86cd799439020",
        scrum_week: 10,
      });

      seed({
        _id: "507f1f77bcf86cd799439019",
        project_id: "507f1f77bcf86cd799439099",
        scrum_week: 4,
      });

      const response = await request(url, { cookie });
      assert.equal(response.status, 200);
      const html = await response.text();
      const sectionPattern = /<section\b[^>]*>([\s\S]*?)<\/section>/g;
      const sections = [...html.matchAll(sectionPattern)];
      assert.equal(sections.length, 4);
      const expected = [
        ["1주차", [firstWeek]],
        ["3주차", [early, late]],
        ["10주차", [tenthWeek]],
        ["주차 미지정", [unassigned, legacy]],
      ];

      for (const [index, [title, rows]] of expected.entries()) {
        const section = sections[index][1];
        const heading = section.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/)?.[1];
        assert.ok(heading?.includes(title), title);
        const links = [...section.matchAll(/href="\/task\/([^"]+)"/g)];
        assert.deepEqual(
          links.map(match => match[1]),
          rows.map(row => row._id),
        );

      }
    },
  );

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
    finish.set("photo", new Blob([gif], { type: "image/gif" }), "screen.gif");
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

  it("accepts completion before or exactly at the deadline without a memo",
    async t => {
      const cookie = await login(alice);
      const deadline = Date.parse("2026-12-10T00:00:00+09:00");
      t.mock.timers.enable({ apis: ["Date"], now: deadline - 1 });
      for (const now of [deadline - 1, deadline]) {
        t.mock.timers.setTime(now);
        const task = seed({
          deadline: new Date(deadline),
          photo: { contentType: "image/gif" },
          commits: [savedCommit],
        });

        const response = await updateTask(cookie, { status: "done" });
        assert.equal(response.status, 303);
        assert.equal(task.complete_date.getTime(), now);
        assert.doesNotMatch(await taskDetail(cookie), /마감 후 완료/);
      }
    },
  );

  it("requires a commit or file in addition to the screenshot", async () => {
    const cookie = await login(alice);
    const task = seed({
      commits: [savedCommit],
      photo: { contentType: "image/gif" },
      deadline: new Date(Date.now() + 60_000),
    });

    const removeCommits = { editCommits: "1" };
    assert.equal((await updateTask(cookie, {
      ...removeCommits,
      status: "done",
    })).status, 400);

    assert.deepEqual(task.commits, [savedCommit]);
    assert.equal(writes, 0);
    const kept = await updateTask(cookie, {
      ...removeCommits,
      status: "done",
      keptCommits: "0",
    });

    assert.equal(kept.status, 303);
    assert.equal((await updateTask(cookie, removeCommits)).status, 400);
    assert.equal(task.is_done, true);
    assert.deepEqual(task.commits, [savedCommit]);
    assert.equal(writes, 1);
    const reopen = await updateTask(cookie, {
      ...removeCommits,
      status: "pending",
    });

    assert.equal(reopen.status, 303);
    assert.equal(task.is_done, false);
    assert.deepEqual(task.commits, []);
  });

  it("allows pending drafts but rejects completion without a screenshot",
    async () => {
      const cookie = await login(alice);
      const task = seed({ deadline: new Date(Date.now() + 60_000) });
      const missing = await request(`/task/${taskId}/attachment`, { cookie });
      assert.equal(missing.status, 404);
      const done = { status: "done" };
      assert.equal((await updateTask(cookie, done)).status, 400);
      const commit = { branch: "main", commits: sha };
      assert.equal((await updateTask(cookie, { ...done, ...commit })).status, 400);
      assert.equal(writes, 0);

      const file = new FormData();
      file.set("_csrf", csrf);
      file.set("attachment", new Blob(["draft"]), "notes.txt");
      const draft = await request(`/task/${taskId}?_method=PUT`, {
        cookie,
        method: "POST",
        body: file,
      });

      assert.equal(draft.status, 303);
      assert.equal(task.attachment.filename, "notes.txt");
      assert.equal(task.is_done, false);
      assert.equal((await updateTask(cookie, done)).status, 400);
      assert.equal((await updateTask(cookie, { ...done, ...commit })).status, 400);
      assert.equal(task.complete_date, undefined);
      assert.deepEqual(task.commits, []);
      assert.equal(writes, 1);
    },
  );

  it("counts a legacy photo only when the stored upload is an image", async t => {
    const cookie = await login(alice);
    const task = seed({
      memo: "작업 결과",
      commits: [savedCommit],
      photo_url: "/uploads/undefined",
    });

    const done = { status: "done" };
    assert.equal((await updateTask(cookie, done)).status, 400);
    const name = randomBytes(5).toString("hex") + ".gif";
    const dir = new URL("../public/uploads/", import.meta.url);
    const path = new URL(name, dir);
    task.photo_url = "/uploads/" + name;
    assert.equal((await updateTask(cookie, done)).status, 400);

    await mkdir(dir, { recursive: true });
    await writeFile(path, "not an image", { flag: "wx" });
    t.after(() => unlink(path));
    assert.equal((await updateTask(cookie, done)).status, 400);
    assert.equal(writes, 0);

    await writeFile(path, gif);
    assert.equal((await updateTask(cookie, done)).status, 303);
    assert.equal(task.is_done, true);
    assert.deepEqual(task.commits, [savedCommit]);
  });

  it("requires a nonblank memo for late completion and keeps its deadline",
    async t => {
      const cookie = await login(alice);
      const deadline = Date.parse("2026-12-10T00:00:00+09:00");
      const nextDeadline = "2026-12-11T00:00";
      t.mock.timers.enable({ apis: ["Date"], now: deadline + 1 });
      const task = seed({
        deadline: new Date(deadline),
        photo: { contentType: "image/gif" },
      });
      for (const fields of [{}, { memo: "  \t" }, { deadline: nextDeadline }]) {
        const denied = await updateTask(cookie, { status: "done", ...fields });
        assert.equal(denied.status, 400);
        assert.match(await denied.text(), /메모/);
      }

      assert.equal(writes, 0);
      assert.equal(task.is_done, false);
      assert.doesNotMatch(await taskDetail(cookie), /마감 후 완료/);

      const noEvidence = await updateTask(cookie, {
        status: "done",
        memo: "보완 완료",
      });

      assert.equal(noEvidence.status, 400);
      assert.match(await noEvidence.text(), /커밋/);
      assert.equal(writes, 0);
      const finish = await updateTask(cookie, {
        status: "done",
        memo: "보완 완료",
        commits: sha,
        branch: "main",
      });

      assert.equal(finish.status, 303);
      assert.equal(task.complete_date.getTime(), deadline + 1);
      assert.equal(task.completion_deadline.getTime(), deadline);
      assert.match(await taskDetail(cookie), /마감 후 완료/);

      const extend = await updateTask(cookie, { deadline: nextDeadline });
      assert.equal(extend.status, 303);
      assert.equal(task.completion_deadline.getTime(), deadline);
      assert.equal((await updateTask(cookie, { memo: " " })).status, 400);
      assert.match(await taskDetail(cookie), /마감 후 완료/);
      const list = await request(`/project/${projectId}/tasks`, { cookie });
      assert.equal(list.status, 200);
      assert.match(await list.text(), /마감 후 완료/);

      const reopen = await updateTask(cookie, { status: "pending", memo: "" });
      assert.equal(reopen.status, 303);
      assert.equal(task.complete_date, undefined);
      assert.equal(task.completion_deadline, undefined);
      assert.doesNotMatch(await taskDetail(cookie), /마감 후 완료/);

      t.mock.timers.setTime(deadline + 2);
      assert.equal((await updateTask(cookie, { status: "done" })).status, 303);
      assert.equal(task.complete_date.getTime(), deadline + 2);
      assert.doesNotMatch(await taskDetail(cookie), /마감 후 완료/);
    },
  );

  it("checks a shortened deadline and accepts a previously saved memo",
    async t => {
      const cookie = await login(alice);
      const now = Date.parse("2026-12-10T09:00:00+09:00");
      t.mock.timers.enable({ apis: ["Date"], now });
      const task = seed({
        deadline: new Date(now + 60_000),
        photo: { contentType: "image/png" },
        commits: [savedCommit],
      });

      const fields = {
        status: "done",
        deadline: "2026-12-10T08:59",
      };

      assert.equal((await updateTask(cookie, fields)).status, 400);
      assert.equal((await updateTask(cookie, { memo: "작업 결과" })).status, 303);
      assert.equal((await updateTask(cookie, fields)).status, 303);
      assert.equal(task.memo, "작업 결과");
      assert.equal(task.completion_deadline.getTime(), now - 60_000);
      assert.match(await taskDetail(cookie), /마감 후 완료/);
    },
  );

  it("uses recorded completion dates on legacy tasks without a snapshot",
    async () => {
      const cookie = await login(alice);
      const task = seed({
        is_done: true,
        commits: [savedCommit],
        photo: { contentType: "image/gif" },
      });

      assert.doesNotMatch(await taskDetail(cookie), /마감 후 완료/);
      task.complete_date = new Date(task.deadline.getTime() + 1);
      assert.match(await taskDetail(cookie), /마감 후 완료/);
      const response = await updateTask(cookie, {
        deadline: "2027-01-01T00:00",
        memo: "기존 완료 기록",
      });

      assert.equal(response.status, 303);
      assert.match(await taskDetail(cookie), /마감 후 완료/);
    },
  );

  it("keeps the last task in each project week", async () => {
    const cookie = await login(alice);
    seed({ scrum_week: 1 });
    seed({
      _id: "507f1f77bcf86cd799439021",
      scrum_week: 2,
    });

    seed({
      _id: "507f1f77bcf86cd799439022",
      project_id: "507f1f77bcf86cd799439020",
      scrum_week: 1,
    });

    seed({ _id: "507f1f77bcf86cd799439023" });
    const url = `/task/${taskId}`;
    const deleteAction = url + "?_method=DELETE";
    const detail = await request(url, { cookie });
    assert.equal(detail.status, 200);
    const html = await detail.text();
    assert.ok(!html.includes(deleteAction));
    assert.match(html, /하나만 남아/);

    for (const [method, path] of [["DELETE", url], ["POST", deleteAction]]) {
      const denied = await request(path, {
        cookie,
        method,
        form: { _csrf: csrf },
      });

      assert.equal(denied.status, 409);
      assert.equal(tasks.size, 4);
    }

    const sibling = seed({
      _id: "507f1f77bcf86cd799439024",
      scrum_week: 1,
      is_done: true,
    });

    const updated = await request(url, { cookie });
    assert.ok((await updated.text()).includes(deleteAction));
    const deleted = await request(deleteAction, {
      cookie,
      method: "POST",
      form: { _csrf: csrf },
    });

    assert.equal(deleted.status, 303);
    assert.equal(tasks.has(taskId), false);
    const last = await request(`/task/${sibling._id}`, {
      cookie,
      method: "DELETE",
      form: { _csrf: csrf },
    });

    assert.equal(last.status, 409);
    assert.ok(tasks.has(sibling._id));
  });

  it("keeps one task during concurrent deletions in a week", async () => {
    const cookie = await login(alice);
    const first = seed({ scrum_week: 1 });
    const second = seed({
      _id: "507f1f77bcf86cd799439025",
      scrum_week: 1,
    });

    // Model the serialization of writes to the same project document.
    const transaction = Project.db.transaction;
    let queued = Promise.resolve();
    mock(Project.db, "transaction", callback => {
      const result = queued.then(() => transaction(callback));
      queued = result.catch(() => {});
      return result;
    });

    const responses = await Promise.all([first, second].map(task =>
      request(`/task/${task._id}`, {
        cookie,
        method: "DELETE",
        form: { _csrf: csrf },
      }),
    ));

    assert.deepEqual(responses.map(response => response.status).sort(), [
      303, 409,
    ]);

    assert.equal(tasks.size, 1);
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
    assert.match(partial, /<li class="[^"]*\blist-group-item\b[^"]*\bd-flex\b/);
    assert.ok(partial.includes(`id="commit-${sha}" value="${sha}"`));
    assert.ok(partial.includes(`for="commit-${sha}">1111111: Fix &lt;layout&gt;</label>`));

    task.commits.push(sha + ": Already saved");
    const empty = await request(url, {
      cookie, headers: { "X-Requested-With": "XMLHttpRequest" },
    });
    assert.match(await empty.text(), /추가할 커밋이 없습니다/);
  });

  it("completes with two files, preserves them across edits and serves the owner", async () => {
    const cookie = await login(alice);
    const task = seed({ commits: [savedCommit] });
    const photo = new FormData();
    photo.set("_csrf", csrf);
    photo.set("status", "done");
    photo.set("memo", "작업 결과");
    photo.set("editCommits", "1");
    photo.set("photo", new Blob([gif], { type: "image/gif" }), "sample.gif");
    photo.set("attachment", new Blob(["original notes"]), "notes.txt");
    const save = await request(`/task/${taskId}?_method=PUT`, {
      cookie, method: "POST", body: photo,
    });
    assert.equal(save.status, 303);
    assert.equal(task.photo.contentType, "image/gif");
    assert.equal(task.attachment.filename, "notes.txt");
    assert.deepEqual(task.commits, []);
    assert.equal(task.is_done, true);
    const completedAt = task.complete_date;
    const edit = await request(`/task/${taskId}`, {
      cookie, method: "PUT", form: { _csrf: csrf, version: "1", memo: "edit" },
    });
    assert.equal(edit.status, 303);
    assert.equal(task.is_done, true);
    assert.equal(task.complete_date, completedAt);
    const response = await request(`/task/${taskId}/photo`, { cookie });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/gif");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), gif);

    const attachmentUrl = `/task/${taskId}/attachment`;
    const html = await taskDetail(cookie);
    assert.ok(html.includes(attachmentUrl));
    assert.match(html, /notes\.txt/);
    const download = await request(attachmentUrl, { cookie });
    assert.equal(download.status, 200);
    assert.match(download.headers.get("content-disposition"), /^attachment;.*notes\.txt/i);
    assert.equal(download.headers.get("content-type"), "application/octet-stream");
    assert.equal(await download.text(), "original notes");

    const replacement = new FormData();
    replacement.set("_csrf", csrf);
    replacement.set("attachment", new Blob(["updated notes"]), "new.txt");
    replacement.set("version", "0");
    const replace = () => request(`/task/${taskId}?_method=PUT`, {
      cookie,
      method: "POST",
      body: replacement,
    });

    assert.equal((await replace()).status, 409);
    assert.equal(task.attachment.filename, "notes.txt");
    replacement.set("version", String(task.__v));
    assert.equal((await replace()).status, 303);
    assert.equal(task.attachment.filename, "new.txt");
    assert.equal(task.complete_date, completedAt);
    assert.equal(await (await request(attachmentUrl, { cookie })).text(), "updated notes");
    const otherCookie = await login(bob);
    for (const url of [`/task/${taskId}/photo`, attachmentUrl]) {
      assert.equal((await request(url, { cookie: otherCookie })).status, 404);
    }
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
