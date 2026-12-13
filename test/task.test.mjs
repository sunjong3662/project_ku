import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import methodOverride from "method-override";
import taskRouter from "../dist/routers/task_router.js";
import User from "../dist/models/user_model.js";
import Project from "../dist/models/project_model.js";
import Task from "../dist/models/task_model.js";
import { encryptGitHubToken } from "../dist/module/github_module.js";

const alice = "507f1f77bcf86cd799439011";
const bob = "507f1f77bcf86cd799439012";
const projectId = "507f1f77bcf86cd799439013";
const taskId = "507f1f77bcf86cd799439014";
const sha = "1".repeat(40);
const savedCommit = sha + ": Fix <layout>";
const gif = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
  "base64",
);

const csrf = "task-test-csrf";
let project, tasks, server, baseUrl, writes, providerCalls;
let restore;
const realFetch = globalThis.fetch;
const dbSession = {};

function mock(object, name, fn) {
  const original = object[name];
  restore.push(() => {
    object[name] = original;
  });

  object[name] = fn;
}

function matchesProject(filter) {
  return (
    project &&
    String(project._id) === String(filter._id) &&
    (filter.$or
      ? filter.$or.some(
          (part) =>
            part.owner_id === project.owner_id ||
            (project.members || []).includes(part.members),
        )
      : String(project.owner_id) === String(filter.owner_id))
  );
}

function seed(fields = {}) {
  const task = {
    _id: taskId,
    project_id: projectId,
    title: "Original task",
    is_done: false,
    deadline: new Date("2026-12-09T09:30:00+09:00"),
    commits: [],
    __v: 0,
    _id: taskId,
    project_id: projectId,
    title: "Original task",
    is_done: false,
    deadline: new Date("2026-12-09T09:30:00+09:00"),
    commits: [],
    __v: 0,
    ...fields,
  };

  tasks.set(task._id, task);
  return task;
}

async function request(path, { cookie, form, ...options } = {}) {
  const headers = {
    ...options.headers,
    ...(cookie ? { cookie } : {}),
  };

  const body = form ? new URLSearchParams(form) : options.body;
  return realFetch(baseUrl + path, {
    ...options,
    headers,
    body,
    redirect: "manual",
    ...options,
    headers,
    body,
    redirect: "manual",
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
    form: {
      _csrf: csrf,
      ...fields,
    },
  });
}

function submitCompletion(cookie, method, fields) {
  return request(`/task/${taskId}/complete`, {
    cookie,
    method,
    form: {
      _csrf: csrf,
      ...fields,
    },
  });
}

function saveEvidence(cookie, fields = {}) {
  return submitCompletion(cookie, "PUT", fields);
}

function completeTask(cookie, fields = {}) {
  return submitCompletion(cookie, "POST", fields);
}

async function taskDetail(cookie) {
  const detail = await request(`/task/${taskId}`, { cookie });

  assert.equal(detail.status, 200);
  return detail.text();
}

describe("Task HTTP routes", () => {
  beforeEach(async () => {
    restore = [];
    const previousSecret = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = "isolated-task-test-session-secret";
    restore.push(() => {
      if (previousSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = previousSecret;
    });

    writes = 0;
    providerCalls = 0;
    project = {
      _id: projectId,
      owner_id: alice,
      git_repo: "team/example",
    };

    tasks = new Map();
    mock(User, "findById", (id) => ({
      select: (fields) => ({
        lean: async () => {
          if (fields === "github_access_token") {
            return { github_access_token: encryptGitHubToken(id, "test-only") };
          }

          return {
            _id: id,
            name: id,
            github_has_repo_scope: true,
          };
        },
      }),
    }));

    mock(Project, "findOne", async (filter) =>
      matchesProject(filter) ? project : null,
    );

    // MongoDB serializes transactions writing to the same project document.
    let queued = Promise.resolve();
    mock(Project.db, "transaction", (callback) => {
    mock(Project.db, "transaction", (callback) => {
      const result = queued.then(() => {
        dbSession.lockedProjectId = null;
        dbSession.checkedTaskId = null;
        dbSession.commitCheckTaskId = null;
        return callback(dbSession);
      });

      queued = result.catch(() => {});
      return result;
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

    mock(Task, "find", (filter) => ({
      select(fields) {
        const { project_id: filterProjectId } = filter;
        if (fields === "commits -_id") {
          assert.deepEqual(filter["commits.0"], { $exists: true });
          assert.ok(filter._id.$ne);
          return {
            session(session) {
              if (session) {
                assert.equal(session, dbSession);
                assert.equal(session.lockedProjectId, filterProjectId);

                session.commitCheckTaskId = filter._id.$ne;
              }

              return this;
            },
            lean: async () =>
              [...tasks.values()]
                .filter(
                  (task) =>
                    task.project_id === filterProjectId &&
                    task._id !== filter._id.$ne &&
                    task.commits?.length,
                )
                .map((task) => ({ commits: task.commits })),
          };
        }

        assert.ok(fields.split(" ").includes("scrum_week"));
        assert.ok(fields.split(" ").includes("completion_deadline"));
        return {
          sort(order) {
            assert.deepEqual(Object.entries(order), [
              ["scrum_week", 1],
              ["deadline", 1],
              ["_id", 1],
              ["scrum_week", 1],
              ["deadline", 1],
              ["_id", 1],
            ]);

            const rows = [...tasks.values()]
              .filter((task) => task.project_id === filterProjectId)
              .sort(
                (a, b) =>
                  (a.scrum_week ?? 0) - (b.scrum_week ?? 0) ||
                  a.deadline - b.deadline ||
                  a._id.localeCompare(b._id),
              );

            return { lean: async () => rows };
          },
        };
      },
    }));

    mock(Task, "findById", async (id) => {
      const task = tasks.get(String(id));
      if (!task) return null;
      return {
        ...task,
        photo: task.photo && { contentType: task.photo.contentType },
        attachment: task.attachment && { filename: task.attachment.filename },
      };
    });

    mock(Task, "exists", (filter) => ({
      session: async (session) => {
        if (session) {
          assert.equal(session, dbSession);
          assert.equal(session.lockedProjectId, filter.project_id);

          session.checkedTaskId = filter._id.$ne;
        }

        const sibling = [...tasks.values()].find(
          (task) =>
            task.project_id === filter.project_id &&
            task.scrum_week === filter.scrum_week &&
            task._id !== filter._id.$ne,
        const sibling = [...tasks.values()].find(
          (task) =>
            task.project_id === filter.project_id &&
            task.scrum_week === filter.scrum_week &&
            task._id !== filter._id.$ne,
        );

        return sibling ? { _id: sibling._id } : null;
      },
    }));

    mock(Task, "findOne", (filter) => ({
      select: async (fields) => {
    mock(Task, "findOne", (filter) => ({
      select: async (fields) => {
        assert.ok(["+photo.data", "+attachment.data"].includes(fields));

        const task = tasks.get(String(filter._id));
        if (task?.project_id !== filter.project_id) return null;
        return fields === "+attachment.data"
          ? { attachment: task.attachment }
          : { photo: task.photo };
      },
    }));

    mock(Task, "findOneAndUpdate", async (filter, update, options) => {
      const task = tasks.get(String(filter._id));
      if (!task || task.project_id !== filter.project_id) return null;
      const versions = filter.__v.$in ?? [filter.__v];
      if (!versions.includes(task.__v)) return null;

      assert.equal(options.runValidators, true);

      if (
        update.$set.scrum_week != null && task.scrum_week != null &&
        update.$set.scrum_week !== task.scrum_week
      ) {
        assert.equal(options.session, dbSession);
        assert.equal(options.session.checkedTaskId, task._id);
      }

      const addedCommit = update.$set.commits?.some(
        (commit) => !task.commits.includes(commit),
      );

      if (addedCommit) {
        assert.equal(options.session, dbSession);
        assert.equal(options.session.commitCheckTaskId, task._id);
      }

      writes++;
      Object.assign(task, update.$set);
      for (const key of Object.keys(update.$unset ?? {})) delete task[key];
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
      return Response.json([
        {
          sha,
          commit: { message: "Fix <layout>\nbody" },
          author: null,
        },
      ]);
      return Response.json([
        {
          sha,
          commit: { message: "Fix <layout>\nbody" },
          author: null,
        },
      ]);
    });

    const app = express();
    app.set("view engine", "ejs");
    app.set("views", fileURLToPath(new URL("../views", import.meta.url)));
    app.use(express.urlencoded({ extended: false }));
    app.use(methodOverride("_method"));
    app.use(
      session({
        secret: "task-tests-only",
        resave: false,
        saveUninitialized: false,
      }),
    );

    app.get("/__login/:id", (req, res) => {
      req.session.userId = req.params.id;
      req.session.csrfToken = csrf;
      res.sendStatus(204);
    });

    app.use(taskRouter);
    app.use((err, req, res, next) => res.sendStatus(err.status ?? 500));
    server = await new Promise((resolve, reject) => {
      const listener = app.listen(0, "127.0.0.1", (error) =>
        error ? reject(error) : resolve(listener),
      );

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

  it(
    "blocks nonmembers on every task route before file or GitHub access",
    async () => {
      seed();
      const cookie = await login(bob);
      for (const [method, path] of [
        ["GET", `/project/${projectId}/tasks`],
        ["GET", `/project/${projectId}/task`],
        ["POST", `/project/${projectId}/task`],
        ["GET", `/task/${taskId}`],
        ["GET", `/task/${taskId}/edit`],
        ["GET", `/task/${taskId}/complete`],
        ["GET", `/task/${taskId}/photo`],
        ["GET", `/task/${taskId}/attachment`],
        ["POST", `/task/${taskId}/complete`],
        ["PUT", `/task/${taskId}/complete`],
        ["POST", `/task/${taskId}?_method=PUT`],
        ["POST", `/task/${taskId}?_method=DELETE`],
      ]) {
        const response = await request(path, {
          method,
          cookie,
          ...(method === "GET" ? {} : { form: { _csrf: csrf } }),
        });

        assert.equal(response.status, 404, path);
        assert.ok(!(await response.text()).includes("Original task"), path);
      }

      assert.equal((await request(`/task/${taskId}`)).status, 302);
      assert.equal(writes, 0);
      assert.equal(providerCalls, 0);
    },
  );

  it("lists weeks in ascending order with unassigned tasks last", async () => {
    const cookie = await login(alice);
    project.total_weeks = 10;
    const url = `/project/${projectId}/tasks`;
    const empty = await request(url, { cookie });

    assert.equal(empty.status, 200);
    assert.ok((await empty.text()).includes("아직 등록된 작업이 없습니다."));

    const unassigned = seed();
    const firstWeek = seed({
      _id: "507f1f77bcf86cd799439015",
      scrum_week: 1,
    });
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
    const early = seed({
      _id: "507f1f77bcf86cd799439017",
      scrum_week: 3,
      is_done: true,
    });

    const legacy = seed({
      _id: "507f1f77bcf86cd799439018",
      scrum_week: null,
    });
    const legacy = seed({
      _id: "507f1f77bcf86cd799439018",
      scrum_week: null,
    });

    const tenthWeek = seed({
      _id: "507f1f77bcf86cd799439020",
      scrum_week: 10,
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

      const createLink = section.match(
        /<a\b[^>]*href="([^"]+\/task\?week=[^"]+)"[^>]*>([\s\S]*?)<\/a>/,
      );

      const week = rows[0].scrum_week;
      if (week == null) {
        assert.equal(createLink, null);
      } else {
        const expectedPath = `/project/${projectId}/task?week=${week}`;

        assert.equal(createLink?.[1], expectedPath);
        assert.match(createLink[2], /작업 생성/);
        const create = await request(createLink[1], { cookie });
        const form = await create.text();
        const selected = /<option\b[^>]*value="(\d+)"[^>]*\sselected\b/g;

        assert.equal(create.status, 200);
        assert.deepEqual(
          [...form.matchAll(selected)].map((match) => match[1]),
          [String(week)],
        );
      }

      const links = [...section.matchAll(/href="\/task\/([^"]+)"/g)];

      assert.deepEqual(
        links.map((match) => match[1]),
        rows.map((row) => row._id),
      );
    }
  });

  it(
    "opens creation at the current week and rejects invalid week links",
    async (t) => {
      const cookie = await login(alice);
      const path = `/project/${projectId}/task`;
      project.total_weeks = 3;
      project.created_at = new Date("2026-12-01T09:00:00+09:00");
      t.mock.timers.enable({
        apis: ["Date"],
        now: Date.parse("2026-12-09T12:00:00+09:00"),
      });

      const page = await request(path, { cookie });

      assert.equal(page.status, 200);
      assert.match(await page.text(), /<option\b[^>]*value="2"\s+selected\b/);

      for (const query of ["week=0", "week=4", "week=1&week=2"]) {
        const response = await request(`${path}?${query}`, { cookie });

        assert.equal(response.status, 400, query);
      }
    },
  );

  it("requires CSRF on every task write", async () => {
    const cookie = await login(alice);
    seed();
    for (const [path, body] of [
      [`/project/${projectId}/task`, new URLSearchParams({ title: "New" })],
      [`/task/${taskId}?_method=PUT`, new FormData()],
      [`/task/${taskId}/complete`, new FormData()],
      [`/task/${taskId}/complete?_method=PUT`, new FormData()],
      [`/task/${taskId}?_method=DELETE`, new URLSearchParams()],
    ]) {
      const response = await request(path, {
        cookie,
        method: "POST",
        body,
      });

      assert.equal(response.status, 403, path);
    }

    assert.equal(writes, 0);
  });

  it("returns 404 for the former evidence and reopen endpoints", async () => {
    const cookie = await login(alice);
    const task = seed({
      is_done: true,
      memo: "원래 메모",
      photo: { contentType: "image/gif" },
      commits: [savedCommit],
    });

    for (const action of ["evidence", "reopen"]) {
      const response = await request(`/task/${taskId}/${action}`, {
        cookie,
        method: "POST",
        form: {
          _csrf: csrf,
          version: "0",
          ...(action === "evidence" && { memo: "수정 요청" }),
        },
      });

      assert.equal(response.status, 404);
    }

    assert.equal(writes, 0);
    assert.equal(task.is_done, true);
    assert.equal(task.memo, "원래 메모");
  });

  it(
    "creates a task, completes it, and preserves its state on normal edits",
    async () => {
      const cookie = await login(alice);
      project.created_at = new Date("2026-12-08T16:25:00Z");
      project.total_weeks = 2;
      const create = await request(`/project/${projectId}/task`, {
        cookie,
        method: "POST",
        form: {
          _csrf: csrf,
          title: " Initial ",
          scrum_week: "2",
        },
      });

      assert.equal(create.status, 303);

      const task = tasks.get(taskId);

      assert.equal(task.title, "Initial");
      assert.equal(task.scrum_week, 2);
      assert.equal(task.deadline.toISOString(), "2026-12-22T15:00:00.000Z");

      for (const path of [create.headers.get("location"), `/task/${taskId}`]) {
        assert.equal((await request(path, { cookie })).status, 200);
      }

      const taskPath = `/task/${taskId}`;
      const detail = await taskDetail(cookie);

      assert.ok(detail.includes(`href="${taskPath}/edit"`));
      assert.ok(detail.includes(`href="${taskPath}/complete"`));

      const calls = providerCalls;
      const editPage = await request(taskPath + "/edit", { cookie });
      const metadata = await editPage.text();

      assert.equal(editPage.status, 200);
      assert.equal(providerCalls, calls);
      assert.match(metadata, /name="title"/);
      assert.match(metadata, /name="assignee_id"/);
      assert.match(metadata, /name="scrum_week"/);
      assert.match(metadata, /<option value="2"[^>]*\bselected\b/);
      assert.doesNotMatch(
        metadata,
        /name="(?:deadline|status|memo|photo|commits)"/,
      );

      assert.ok(!metadata.includes(taskPath + "/reopen"));

      const completePage = await request(taskPath + "/complete?branch=main", {
        cookie,
      });

      assert.equal(completePage.status, 200);

      const evidence = await completePage.text();

      assert.ok(evidence.includes("Fix &lt;layout&gt;"));
      assert.ok(evidence.includes(sha));
      const taskForm = evidence.match(
        /<form\b[^>]*id="task-evidence-form"[^>]*>/,
      );

      assert.ok(taskForm?.[0].includes(`action="${taskPath}/complete"`));
      assert.match(evidence, />\s*완료 처리\s*<\/button>/);
      assert.doesNotMatch(evidence, /임시 저장|\/evidence"|formaction=/);
      assert.doesNotMatch(
        evidence,
        /name="(?:status|title|assignee_id|deadline|scrum_week)"/,
      );

      const finish = new FormData();
      for (const [key, value] of Object.entries({
        _csrf: csrf,
        version: "0",
        memo: "memo",
        editCommits: "1",
        commits: sha,
        branch: "main",
      }))
        finish.set(key, value);

      finish.set("photo", new Blob([gif], { type: "image/gif" }), "screen.gif");
      const response = await request(`/task/${taskId}/complete`, {
        cookie,
        method: "POST",
        body: finish,
      });

      assert.equal(response.status, 303);
      assert.equal(task.title, "Initial");
      assert.ok(task.is_done && task.complete_date instanceof Date);
      assert.deepEqual(task.commits, [sha + ": Fix <layout>"]);

      const completedAt = task.complete_date;
      const completedPage = await request(`/task/${taskId}/edit`, { cookie });

      assert.equal(completedPage.status, 200);
      const completedForm = await completedPage.text();

      assert.doesNotMatch(
        completedForm,
        /\/reopen"|미완료로 되돌리기|name="status"/,
      );

      const evidencePage = await request(taskPath + "/complete", { cookie });
      const completedEvidence = await evidencePage.text();
      const editAction = `${taskPath}/complete?_method=PUT`;

      assert.equal(evidencePage.status, 200);
      assert.ok(completedEvidence.includes(`action="${editAction}"`));
      assert.match(completedEvidence, />\s*완료 수정\s*<\/button>/);
      assert.match(await taskDetail(cookie), />\s*완료 수정\s*<\/a>/);
      assert.doesNotMatch(completedEvidence, /임시 저장|완료 처리\s*<\/button>/);
      assert.ok(!completedEvidence.includes(taskPath + "/reopen"));
      assert.equal((await updateTask(cookie, { version: "0" })).status, 409);
      assert.equal(
        (
          await updateTask(cookie, {
            version: "1",
            title: "Edited",
          })
        ).status,
        303,
      );

      assert.equal(task.complete_date, completedAt);
      assert.equal(task.title, "Edited");
      assert.equal(task.memo, "memo");
      assert.deepEqual(task.photo.data, gif);
      assert.deepEqual(task.commits, [sha + ": Fix <layout>"]);
      const directReset = await updateTask(cookie, { status: "pending" });

      assert.equal(directReset.status, 400);
      assert.equal((await completeTask(cookie)).status, 409);
      assert.equal(task.is_done, true);
      assert.equal(task.complete_date, completedAt);
      assert.equal(task.completion_deadline.getTime(), task.deadline.getTime());

      const last = await request(`/task/${taskId}`, {
        cookie,
        method: "DELETE",
        form: { _csrf: csrf },
      });

      assert.equal(last.status, 409);
      const sibling = seed({
        _id: "507f1f77bcf86cd799439015",
        scrum_week: 2,
      });

      const deleted = await request(`/task/${taskId}?_method=DELETE`, {
        cookie,
        method: "POST",
        form: { _csrf: csrf },
      });

      assert.equal(deleted.status, 303);
      assert.deepEqual([...tasks.keys()], [sibling._id]);
    },
  );

  it(
    "accepts completion before or exactly at the deadline without a memo",
    async (t) => {
      const cookie = await login(alice);
      const deadline = Date.parse("2026-12-10T00:00:00+09:00");
      t.mock.timers.enable({
        apis: ["Date"],
        now: deadline - 1,
      });

      for (const now of [deadline - 1, deadline]) {
        t.mock.timers.setTime(now);
        const task = seed({
          deadline: new Date(deadline),
          photo: { contentType: "image/gif" },
          commits: [savedCommit],
        });

        const response = await completeTask(cookie);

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

    assert.equal((await completeTask(cookie, removeCommits)).status, 400);

    assert.deepEqual(task.commits, [savedCommit]);
    assert.equal(writes, 0);

    const kept = await completeTask(cookie, {
      ...removeCommits,
      keptCommits: "0",
    });

    assert.equal(kept.status, 303);
    assert.equal((await saveEvidence(cookie, removeCommits)).status, 400);
    assert.equal(task.is_done, true);
    assert.deepEqual(task.commits, [savedCommit]);
    assert.equal(writes, 1);
  });

  it(
    "rejects pending evidence writes and completion without a screenshot",
    async () => {
      const cookie = await login(alice);
      const task = seed({ deadline: new Date(Date.now() + 60_000) });
      const missing = await request(`/task/${taskId}/attachment`, { cookie });

      assert.equal(missing.status, 404);

      assert.equal((await completeTask(cookie)).status, 400);

      const commit = {
        branch: "main",
        commits: sha,
      };

      assert.equal((await completeTask(cookie, commit)).status, 400);

      assert.equal(writes, 0);

      const file = new FormData();
      file.set("_csrf", csrf);
      file.set("memo", "작성 중");
      file.set("attachment", new Blob(["notes"]), "notes.txt");
      const pending = await request(`/task/${taskId}/complete?_method=PUT`, {
        cookie,
        method: "POST",
        body: file,
      });

      assert.equal(pending.status, 409);
      assert.equal(task.attachment, undefined);
      assert.equal(task.memo, undefined);
      assert.equal(task.is_done, false);

      const incomplete = await request(`/task/${taskId}/complete`, {
        cookie,
        method: "POST",
        body: file,
      });

      assert.equal(incomplete.status, 400);
      assert.equal(task.attachment, undefined);
      assert.equal(task.complete_date, undefined);
      assert.deepEqual(task.commits, []);
      assert.equal(writes, 0);
    },
  );

  it(
    "saves a memo alone only after confirmation and leaves the task open",
    async () => {
      const cookie = await login(alice);
      const task = seed({ memo: "기존 메모" });
      const fields = {
        memo: "첫 줄\n<두 번째 줄>",
        version: "0",
      };

      const prompt = await completeTask(cookie, fields);
      const html = await prompt.text();

      assert.equal(prompt.status, 200);
      assert.match(prompt.headers.get("content-type"), /text\/html/);
      assert.ok(html.includes(`action="/task/${taskId}/complete"`));
      assert.match(html, /name="confirmMemoOnly"[^>]*value="1"/);
      assert.match(
        html,
        /미완료로 남습니다\.\s*<br\s*\/?>\s*완료를 누르면 메모만 저장됩니다\./,
      );

      assert.match(html, /name="version"[^>]*value="0"/);
      assert.match(html, new RegExp(`name="_csrf"[^>]*value="${csrf}"`));
      assert.match(html, /첫 줄[\s\S]*&lt;두 번째 줄&gt;/);
      assert.equal(writes, 0);
      assert.equal(task.memo, "기존 메모");
      assert.equal(task.is_done, false);

      const confirmed = {
        ...fields,
        confirmMemoOnly: "1",
      };

      const denied = await completeTask(cookie, {
        ...confirmed,
        _csrf: "invalid",
      });

      assert.equal(denied.status, 403);
      assert.equal(writes, 0);

      const result = await completeTask(cookie, confirmed);

      assert.equal(result.status, 303);
      assert.equal(task.memo, fields.memo);
      assert.equal(task.is_done, false);
      assert.equal(task.complete_date, undefined);
      assert.equal(task.completion_deadline, undefined);
      assert.equal((await completeTask(cookie, confirmed)).status, 409);
      assert.equal(writes, 1);
    },
  );

  it("rejects invalid confirmations without changing the memo", async () => {
    const cookie = await login(alice);
    const task = seed();
    const fields = {
      memo: "중간 기록",
      version: "0",
      confirmMemoOnly: "1",
    };

    for (const overrides of [{ memo: "  " }, { confirmMemoOnly: "yes" }]) {
      const response = await completeTask(cookie, {
        ...fields,
        ...overrides,
      });

      assert.equal(response.status, 400);
    }

    const body = new URLSearchParams({
      _csrf: csrf,
      ...fields,
    });

    body.append("confirmMemoOnly", "1");
    const duplicate = await request(`/task/${taskId}/complete`, {
      cookie,
      method: "POST",
      body,
    });

    assert.equal(duplicate.status, 400);
    task.photo = { contentType: "image/gif" };
    assert.equal((await completeTask(cookie, fields)).status, 400);
    task.is_done = true;
    assert.equal((await completeTask(cookie, fields)).status, 409);
    assert.equal(task.memo, undefined);
    assert.equal(writes, 0);
  });

  it("keeps an attachment until memo-only removal is confirmed", async () => {
    const cookie = await login(alice);
    const task = seed({ attachment: { filename: "previous.txt" } });
    const fields = {
      memo: "파일 재검토 중",
      version: "0",
      removeAttachment: "1",
    };

    const prompt = await completeTask(cookie, fields);

    assert.equal(prompt.status, 200);
    assert.match(await prompt.text(), /name="removeAttachment"[^>]*value="1"/);
    assert.equal(task.attachment.filename, "previous.txt");
    assert.equal(writes, 0);

    const confirmed = await completeTask(cookie, {
      ...fields,
      confirmMemoOnly: "1",
    });

    assert.equal(confirmed.status, 303);
    assert.equal(task.attachment, undefined);
    assert.equal(task.memo, fields.memo);
    assert.equal(task.is_done, false);
    assert.equal(writes, 1);
  });

  it(
    "requires a stored screenshot before completing a task with a commit",
    async () => {
      const cookie = await login(alice);
      const task = seed({
        memo: "작업 결과",
        commits: [savedCommit],
      });

      assert.equal((await completeTask(cookie)).status, 400);

      const photoPath = `/task/${taskId}/photo`;
      assert.equal((await request(photoPath, { cookie })).status, 404);
      assert.equal(writes, 0);

      task.photo = {
        data: gif,
        contentType: "image/gif",
      };

      assert.equal((await completeTask(cookie)).status, 303);
      assert.equal(task.is_done, true);
      assert.deepEqual(task.commits, [savedCommit]);

      const remove = await saveEvidence(cookie, {
        version: String(task.__v),
        removePhoto: "1",
        confirmReopen: "1",
      });

      assert.equal(remove.status, 303);
      assert.equal(task.photo, undefined);
      assert.equal((await request(photoPath, { cookie })).status, 404);
      assert.equal(task.is_done, false);
      assert.deepEqual(task.commits, [savedCommit]);
    },
  );

  it(
    "requires a nonblank memo for late completion and keeps its deadline",
    async (t) => {
      const cookie = await login(alice);
      const deadline = Date.parse("2026-12-10T00:00:00+09:00");
      project.created_at = new Date("2026-12-03T09:30:00+09:00");
      project.total_weeks = 2;
      t.mock.timers.enable({
        apis: ["Date"],
        now: deadline + 1,
      });

      const task = seed({
        scrum_week: 1,
        deadline: new Date(deadline),
        photo: { contentType: "image/gif" },
      });

      seed({
        _id: "507f1f77bcf86cd799439015",
        scrum_week: 1,
      });

      for (const fields of [{}, { memo: "  \t" }]) {
        const denied = await completeTask(cookie, fields);

        assert.equal(denied.status, 400);
        assert.match(await denied.text(), /메모/);
      }

    assert.equal(writes, 0);
    assert.equal(task.is_done, false);
    assert.doesNotMatch(await taskDetail(cookie), /마감 후 완료/);

      const noEvidence = await completeTask(cookie, { memo: "보완 완료" });

      assert.equal(noEvidence.status, 400);
      assert.match(await noEvidence.text(), /커밋/);
      assert.equal(writes, 0);

      const finish = await completeTask(cookie, {
        memo: "보완 완료",
        commits: sha,
        branch: "main",
      });

    assert.equal(finish.status, 303);
    assert.equal(task.complete_date.getTime(), deadline + 1);
    assert.equal(task.completion_deadline.getTime(), deadline);
    assert.match(await taskDetail(cookie), /마감 후 완료/);

      const extend = await updateTask(cookie, { scrum_week: "2" });
      const extendedMs = Date.parse("2026-12-17T00:00:00+09:00");

      assert.equal(extend.status, 303);
      assert.equal(task.deadline.getTime(), extendedMs);
      assert.equal(task.completion_deadline.getTime(), deadline);
      assert.equal((await saveEvidence(cookie, { memo: " " })).status, 400);
      assert.match(await taskDetail(cookie), /마감 후 완료/);

      const list = await request(`/project/${projectId}/tasks`, { cookie });

      assert.equal(list.status, 200);
      assert.match(await list.text(), /마감 후 완료/);

      t.mock.timers.setTime(deadline + 2);
      const duplicate = await completeTask(cookie, { memo: "다시 완료" });

      assert.equal(duplicate.status, 409);
      assert.equal(task.complete_date.getTime(), deadline + 1);
      assert.equal(task.completion_deadline.getTime(), deadline);
      assert.equal(task.memo, "보완 완료");
      assert.match(await taskDetail(cookie), /마감 후 완료/);

      const removePhoto = {
        removePhoto: "1",
        confirmReopen: "1",
        version: "2",
      };

      const staleRemoval = await saveEvidence(cookie, {
        ...removePhoto,
        version: "0",
      });

      assert.equal(staleRemoval.status, 409);
      assert.equal((await saveEvidence(cookie, removePhoto)).status, 303);
      assert.equal(task.is_done, false);
      assert.equal(task.complete_date, undefined);
      assert.equal(task.completion_deadline, undefined);
      assert.equal(task.deadline.getTime(), extendedMs);
      assert.deepEqual(task.commits, [savedCommit]);
      assert.equal(task.photo, undefined);
      assert.doesNotMatch(await taskDetail(cookie), /마감 후 완료/);
      assert.equal((await saveEvidence(cookie, removePhoto)).status, 409);

      const staleSave = await saveEvidence(cookie, { memo: "편집 중" });
      assert.equal(staleSave.status, 409);
      assert.equal(task.memo, "보완 완료");

      const replacement = new FormData();
      replacement.set("_csrf", csrf);
      replacement.set("version", String(task.__v));
      replacement.set("memo", "");
      const newPhoto = new Blob([gif], { type: "image/gif" });
      replacement.set("photo", newPhoto, "new.gif");
      const onTime = await request(`/task/${taskId}/complete`, {
        cookie,
        method: "POST",
        body: replacement,
      });

      assert.equal(onTime.status, 303);
      assert.deepEqual(task.photo.data, gif);
      assert.equal(task.complete_date.getTime(), deadline + 2);
      assert.equal(task.completion_deadline.getTime(), extendedMs);
      assert.doesNotMatch(await taskDetail(cookie), /마감 후 완료/);
    },
  );

  it(
    "isolates metadata, evidence and state actions across writes",
    async (t) => {
      const cookie = await login(alice);
      const now = Date.parse("2026-12-10T09:00:00+09:00");
      t.mock.timers.enable({
        apis: ["Date"],
        now,
      });

      const task = seed({
        deadline: new Date(now - 60_000),
        photo: { contentType: "image/png" },
        commits: [savedCommit],
      });

      const metadata = [
        { title: "변경 시도" },
        { assignee_id: alice },
        { scrum_week: "1" },
      ];

      const evidence = [
        { memo: "변경 시도" },
        { commits: sha },
        { branch: "main" },
      ];

      const status = [
        { status: "done" },
        { is_done: "true" },
        { complete_date: "2026-12-10" },
        { completion_deadline: "2026-12-11" },
      ];

      for (const [operation, forbidden] of [
        [updateTask, [...evidence, ...status]],
        [saveEvidence, [...metadata, ...status]],
        [completeTask, [...metadata, ...status]],
      ]) {
        task.is_done = operation === saveEvidence;
        for (const fields of forbidden) {
          const response = await operation(cookie, fields);
          assert.equal(response.status, 400);
        }
      }

      const body = new FormData();
      body.set("_csrf", csrf);
      body.set("attachment", new Blob(["proof"]), "notes.txt");
      const response = await request(`/task/${taskId}?_method=PUT`, {
        cookie,
        method: "POST",
        body,
      });

      assert.equal(response.status, 400);
      task.is_done = false;
      assert.equal(writes, 0);
      assert.equal(task.memo, undefined);
      assert.equal(task.deadline.getTime(), now - 60_000);
      const completed = await completeTask(cookie, { memo: "작업 결과" });

      assert.equal(completed.status, 303);
      assert.equal(task.memo, "작업 결과");
      assert.equal(task.completion_deadline.getTime(), now - 60_000);
      assert.match(await taskDetail(cookie), /마감 후 완료/);
    },
  );

  it(
    "uses recorded completion dates on legacy tasks without a snapshot",
    async () => {
      const cookie = await login(alice);
      project.created_at = new Date("2026-12-01T09:30:00+09:00");
      const task = seed({
        is_done: true,
        deadline: new Date("2026-12-09T09:30:37.123+09:00"),
        commits: [savedCommit],
        photo: { contentType: "image/gif" },
      });

      assert.doesNotMatch(await taskDetail(cookie), /마감 후 완료/);

      task.complete_date = new Date(task.deadline.getTime() + 1);

      assert.match(await taskDetail(cookie), /마감 후 완료/);

      const initialDeadline = task.deadline.getTime();
      const completedAt = task.complete_date.getTime();
      const editor = await request(`/task/${taskId}/edit`, { cookie });

      assert.equal(editor.status, 200);
      assert.match(await editor.text(), /<option value=""[^>]*\bselected\b/);

      const keepUnassigned = await updateTask(cookie, {
        title: "기존 작업",
        scrum_week: "",
      });

      assert.equal(keepUnassigned.status, 303);
      assert.equal(task.scrum_week, undefined);
      assert.equal(task.deadline.getTime(), initialDeadline);
      assert.equal(task.completion_deadline, undefined);

      const response = await updateTask(cookie, { scrum_week: "2" });

      assert.equal(response.status, 303);
      assert.equal(task.scrum_week, 2);
      assert.equal(task.deadline.toISOString(), "2026-12-14T15:00:00.000Z");
      assert.equal(task.completion_deadline.getTime(), initialDeadline);
      assert.equal(task.complete_date.getTime(), completedAt);
      assert.match(await taskDetail(cookie), /마감 후 완료/);
    },
  );

  it(
    "moves tasks only within the plan and keeps the source week occupied",
    async () => {
      const cookie = await login(alice);
      project.created_at = new Date("2026-12-08T16:25:00Z");
      project.total_weeks = 2;
      const task = seed({ scrum_week: 1 });
      const originalDeadline = task.deadline.getTime();

      for (const week of ["", "0", "-1", "3", "1.5", "invalid"]) {
        const invalid = await updateTask(cookie, { scrum_week: week });
        assert.equal(invalid.status, 400, week);
      }

      const denied = await updateTask(cookie, {
        scrum_week: "2",
        title: "Must not change",
      });

      assert.equal(denied.status, 409);
      assert.equal(writes, 0);
      assert.equal(task.title, "Original task");
      assert.equal(task.scrum_week, 1);
      assert.equal(task.deadline.getTime(), originalDeadline);

      const sameWeek = await updateTask(cookie, { scrum_week: "1" });
      assert.equal(sameWeek.status, 303);
      assert.equal(task.deadline.getTime(), originalDeadline);

      const sibling = seed({
        _id: "507f1f77bcf86cd799439015",
        scrum_week: 1,
      });

      const moved = await updateTask(cookie, { scrum_week: "2" });
      assert.equal(moved.status, 303);
      assert.equal(task.scrum_week, 2);
      assert.equal(task.deadline.toISOString(), "2026-12-22T15:00:00.000Z");
      assert.equal(sibling.scrum_week, 1);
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
    assert.doesNotMatch(html, /taskDeleteDialog/);
    assert.match(html, /하나만 남아/);

    for (const [method, path] of [
      ["DELETE", url],
      ["POST", deleteAction],
    ]) {
    for (const [method, path] of [
      ["DELETE", url],
      ["POST", deleteAction],
    ]) {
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

    const updated = await taskDetail(cookie);
    const dialogPattern =
      /<dialog\b[^>]*id="taskDeleteDialog"[^>]*>[\s\S]*?<\/dialog>/;

    const dialog = updated.match(dialogPattern)?.[0];
    assert.ok(dialog);
    const outside = updated.replace(dialog, "");
    const trigger = outside.match(/<button\b[^>]*#taskDeleteDialog"[^>]*>/);
    assert.ok(trigger);
    assert.match(trigger[0], /type="button"/);
    assert.match(trigger[0], /data-bs-toggle="dialog"/);
    assert.ok(!outside.includes(deleteAction));

    const cancel = dialog.match(/<button\b[^>]*>\s*취소\s*<\/button>/)?.[0];
    assert.ok(cancel);
    assert.match(cancel, /type="button"/);
    assert.match(cancel, /data-bs-dismiss="dialog"/);

    const form = dialog.match(/<form\b[^>]*>[\s\S]*?<\/form>/)?.[0];
    assert.ok(form?.includes(`action="${deleteAction}"`));
    assert.match(form, /method="post"/);
    assert.ok(form.includes(`name="_csrf" value="${csrf}"`));
    assert.match(form, /<button\b[^>]*type="submit"[^>]*>/);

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

    const responses = await Promise.all(
      [first, second].map((task) =>
        request(`/task/${task._id}`, {
          cookie,
          method: "DELETE",
          form: { _csrf: csrf },
        }),
      ),
    );
    const responses = await Promise.all(
      [first, second].map((task) =>
        request(`/task/${task._id}`, {
          cookie,
          method: "DELETE",
          form: { _csrf: csrf },
        }),
      ),
    );

    assert.deepEqual(
      responses.map((response) => response.status).sort(),
      [303, 409],
    );

    assert.equal(tasks.size, 1);
  });

  it(
    "renders Bootstrap commit rows for both full pages and branch changes",
    async () => {
      const cookie = await login(alice);
      const task = seed();
      const saved = "2".repeat(40);
      task.commits = [saved + ": fix: Align <layout>"];
      const detail = await taskDetail(cookie);

      assert.match(detail, />\s*2222222: fix: Align &lt;layout&gt;\s*<\/td>/);
      assert.deepEqual(task.commits, [saved + ": fix: Align <layout>"]);

      const url = `/task/${taskId}/complete?branch=main`;
      const page = await (await request(url, { cookie })).text();

      assert.match(page, /id="branch" form="branch-query"/);
      assert.match(page, /class="spinner-border" role="status"/);
      assert.match(page, /for="saved-0">2222222: fix: Align &lt;layout&gt;/);

      const response = await request(url, {
        cookie,
        headers: { "X-Requested-With": "XMLHttpRequest" },
      });

      assert.equal(response.status, 200);
      assert.match(response.headers.get("vary"), /X-Requested-With/i);

      const partial = await response.text();

      assert.ok(!partial.includes("<form"));
      assert.ok(partial.includes('<ul id="commits" class="list-group"'));
      assert.match(
        partial,
        /<li class="[^"]*\blist-group-item\b[^"]*\bd-flex\b/,
      );

      assert.ok(partial.includes(`id="commit-${sha}" value="${sha}"`));
      assert.ok(
        partial.includes(
          `for="commit-${sha}">1111111: Fix &lt;layout&gt;</label>`,
        ),
      );

      task.commits.push(sha + ": Already saved");
      const empty = await request(url, {
        cookie,
        headers: { "X-Requested-With": "XMLHttpRequest" },
      });

      assert.match(await empty.text(), /추가할 커밋이 없습니다/);
    },
  );

  it(
    "shows the first five commit choices and folds the rest under 더보기",
    async () => {
      const cookie = await login(alice);
      seed();
      const history = Array.from("abcdef123456", (digit) => digit.repeat(40));

    const usedSha = history[0];
    seed({
      _id: "507f1f77bcf86cd799439015",
      commits: [usedSha + ": Used"],
    });

      let rows = [];
      const baseFetch = globalThis.fetch;
      mock(globalThis, "fetch", async (url) => {
        if (!new URL(url).pathname.endsWith("/commits")) return baseFetch(url);
        return Response.json(rows);
      });

      const url = `/task/${taskId}/complete?branch=main`;
      const values = /name="commits"[^>]*value="([a-f0-9]{40})"/g;
      for (const count of [5, history.length]) {
        rows = history.slice(0, count).map((sha) => ({
          sha,
          commit: { message: "Commit " + sha[0] },
        }));

        const ordered = [...history.slice(1, count), usedSha];
        for (const headers of [{}, { "X-Requested-With": "XMLHttpRequest" }]) {
          const page = await request(url, {
            cookie,
            headers,
          });

          assert.equal(page.status, 200);

          const html = await page.text();
          const visible = html.match(
            /<ul\b[^>]*id="commits"[^>]*>([\s\S]*?)<\/ul>/,
          );

          assert.ok(visible);
          assert.deepEqual(
            Array.from(visible[1].matchAll(values), (m) => m[1]),
            ordered.slice(0, 5),
          );

          if (count === 5) {
            assert.doesNotMatch(html, /더보기/);

            continue;
          }

          const more = html.match(/<details\b([^>]*)>([\s\S]*?)<\/details>/);

          assert.ok(more);
          assert.doesNotMatch(more[1], /\bopen\b/);
          assert.match(more[2], /<summary\b[^>]*>\s*더보기\s*<\/summary>/);
          assert.deepEqual(
            Array.from(more[2].matchAll(values), (m) => m[1]),
            ordered.slice(5),
          );

          const usedInput = new RegExp(
            `<input\\b[^>]*value="${usedSha}"[^>]*>`,
          );

          assert.match(more[2].match(usedInput)?.[0] ?? "", /\bdisabled\b/);
        }
      }
    },
  );

  it(
    "applies the task start date on lookup and save unless all dates are " +
      "selected",
    async () => {
      const cookie = await login(alice);
      const url = `/task/${taskId}/complete?branch=main`;
      const baseFetch = globalThis.fetch;
      const starts = [];
      mock(globalThis, "fetch", async (url) => {
        const { pathname, searchParams } = new URL(url);
        if (!pathname.endsWith("/commits")) return baseFetch(url);
        const since = searchParams.get("since");
        starts.push(since);
        return Response.json(
          since
            ? []
            : [
                {
                  sha,
                  commit: { message: "Old change" },
                },
              ],
        );
      });

      project.created_at = new Date("2026-12-10T17:34:56.000Z");
      const createdAt = new Date("2026-12-15T03:04:05.000Z");
      for (const [fields, expected] of [
        [{}, "2012-10-17T21:13:27.000Z"],
        [{ createdAt }, createdAt.toISOString()],
        [
          {
            scrum_week: 1,
            createdAt,
          },
          project.created_at.toISOString(),
        ],
        [
          {
            scrum_week: 2,
            createdAt,
          },
          "2026-12-17T15:00:00.000Z",
        ],
      ]) {
        seed({
          ...fields,
          photo: { contentType: "image/gif" },
        });

        for (const headers of [{}, { "X-Requested-With": "XMLHttpRequest" }]) {
          assert.equal(
            (
              await request(url, {
                cookie,
                headers,
              })
            ).status,
            200,
          );

          assert.equal(starts.pop(), expected);
        }
      }

      const fields = {
        branch: "main",
        commits: sha,
        memo: "작업 결과",
      };

      assert.equal((await completeTask(cookie, fields)).status, 400);
      assert.equal(starts.pop(), "2026-12-17T15:00:00.000Z");

      for (const headers of [{}, { "X-Requested-With": "XMLHttpRequest" }]) {
        const all = await request(url + "&commitRange=all", {
          cookie,
          headers,
        });

        assert.equal(all.status, 200);
        assert.match(await all.text(), /Old change/);
        assert.equal(starts.pop(), null);
      }

      const saved = await completeTask(cookie, {
        ...fields,
        commitRange: "all",
      });

      assert.equal(saved.status, 303);
      assert.equal(starts.pop(), null);
      assert.equal(writes, 1);
    },
  );

  it(
    "lists commits linked to other tasks last, preserving each group's order",
    async () => {
      const cookie = await login(alice);
      const [usedA, freeA, usedB, freeB, shared, own] = [
        "d",
        "3",
        "a",
        "1",
        "4",
        "9",
      ].map((digit) => digit.repeat(40));

      const saved = [shared + ": Shared", own + ": Own"];
      const task = seed({
        commits: [...saved],
        photo: { contentType: "image/gif" },
      });

      seed({
        _id: "507f1f77bcf86cd799439015",
        commits: [usedB + ": Used B", shared + ": Shared", usedA + ": Used A"],
      });

      const baseFetch = globalThis.fetch;
      mock(globalThis, "fetch", async (url) => {
        if (!new URL(url).pathname.endsWith("/commits")) return baseFetch(url);
        const history = [usedA, freeA, shared, usedB, own, freeB];
        return Response.json(
          history.map((sha) => ({
            sha,
            commit: { message: "Commit " + sha[0] },
          })),
        );
      });

      const url = `/task/${taskId}/complete?branch=main`;
      const form = new URLSearchParams({
        _csrf: csrf,
        editCommits: "1",
        memo: "작업 결과",
      });

      for (const headers of [{}, { "X-Requested-With": "XMLHttpRequest" }]) {
        const response = await request(url, {
          cookie,
          headers,
        });

        assert.equal(response.status, 200);

        const html = await response.text();
        const options = /name="commits"[^>]*value="([a-f0-9]{40})"/g;
        const order = Array.from(html.matchAll(options), (match) => match[1]);

        assert.deepEqual(order, [freeA, freeB, usedA, usedB]);

        if (!headers["X-Requested-With"]) {
          const kept = /name="keptCommits"[^>]*value="(\d+)"/g;
          const indexes = Array.from(html.matchAll(kept), (match) => match[1]);

          assert.deepEqual(indexes, ["1", "0"]);

          for (const index of indexes) form.append("keptCommits", index);
        }
      }

      const result = await request(`/task/${taskId}/complete`, {
        cookie,
        method: "POST",
        body: form,
      });

    assert.equal(result.status, 303);
    assert.deepEqual(task.commits, saved);
  });

  it("disables a commit used on another task in the same project", async () => {
    const cookie = await login(alice);
    const task = seed({
      is_done: true,
      complete_date: new Date("2026-12-01"),
      photo: { contentType: "image/gif" },
      attachment: { filename: "proof.txt" },
    });

    const sibling = seed({
      _id: "507f1f77bcf86cd799439015",
      commits: [savedCommit],
    });

    const url = `/task/${taskId}/complete?branch=main`;
    const input = new RegExp(`<input\\b[^>]*value="${sha}"[^>]*>`);
    for (const headers of [{}, { "X-Requested-With": "XMLHttpRequest" }]) {
      const page = await request(url, {
        cookie,
        headers,
      });

      assert.equal(page.status, 200);

      const html = await page.text();

      assert.match(html.match(input)?.[0] ?? "", /\bdisabled\b/);
      assert.match(html, /<li class="[^"]*bg-subtle-secondary/);
      assert.match(html, /다른 작업에 연결됨/);
    }

    const fields = {
      branch: "main",
      commits: sha,
    };

    assert.equal((await saveEvidence(cookie, fields)).status, 409);
    assert.deepEqual(task.commits, []);
    assert.equal(writes, 0);

    task.commits = [savedCommit];
    const keep = await saveEvidence(cookie, {
      editCommits: "1",
      keptCommits: "0",
    });

    assert.equal(keep.status, 303);
    assert.deepEqual(task.commits, [savedCommit]);

    task.commits = [];
    sibling.project_id = "507f1f77bcf86cd799439099";
    const separate = await request(url, { cookie });
    const checkbox = (await separate.text()).match(input)?.[0];

    assert.ok(checkbox);
    assert.doesNotMatch(checkbox, /\bdisabled\b/);
    assert.equal((await saveEvidence(cookie, fields)).status, 303);
    assert.deepEqual(task.commits, [savedCommit]);
  });

  it("prevents duplicate commit claims during concurrent completion", async () => {
    const cookie = await login(alice);
    const photo = { contentType: "image/gif" };
    const first = seed({ photo });
    const second = seed({
      _id: "507f1f77bcf86cd799439015",
      photo,
    });

    const responses = await Promise.all(
      [first, second].map((task) =>
        request(`/task/${task._id}/complete`, {
          method: "POST",
          cookie,
          form: {
            _csrf: csrf,
            branch: "main",
            commits: sha,
            memo: "작업 결과",
          },
        }),
      ),
    );

    assert.deepEqual(
      responses.map((response) => response.status).sort(),
      [303, 409],
    );

    assert.deepEqual(
      [first, second].flatMap((task) => task.commits),
      [savedCommit],
    );

    assert.equal([first, second].filter((task) => task.is_done).length, 1);
    assert.equal(writes, 1);
  });

  it(
    "completes with two files, preserves them across edits and serves " +
      "the owner",
    async () => {
      const cookie = await login(alice);
      const task = seed({ commits: [savedCommit] });
      const photo = new FormData();
      photo.set("_csrf", csrf);
      photo.set("memo", "작업 결과");
      photo.set("editCommits", "1");
      photo.set("photo", new Blob([gif], { type: "image/gif" }), "sample.gif");
      photo.set("attachment", new Blob(["original notes"]), "notes.txt");
      const save = await request(`/task/${taskId}/complete`, {
        cookie,
        method: "POST",
        body: photo,
      });

      assert.equal(save.status, 303);
      assert.equal(task.photo.contentType, "image/gif");
      assert.equal(task.attachment.filename, "notes.txt");
      assert.deepEqual(task.commits, []);
      assert.equal(task.is_done, true);

      const completedAt = task.complete_date;
      const edit = await request(`/task/${taskId}/complete?_method=PUT`, {
        cookie,
        method: "POST",
        form: {
          _csrf: csrf,
          version: "1",
          memo: "edit",
        },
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
      assert.match(
        download.headers.get("content-disposition"),
        /^attachment;.*notes\.txt/i,
      );

      assert.equal(
        download.headers.get("content-type"),
        "application/octet-stream",
      );

      assert.equal(await download.text(), "original notes");

      const replacement = new FormData();
      replacement.set("_csrf", csrf);
      replacement.set("attachment", new Blob(["updated notes"]), "new.txt");
      replacement.set("version", "0");
      const replace = () =>
        request(`/task/${taskId}/complete?_method=PUT`, {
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
      assert.equal(
        await (await request(attachmentUrl, { cookie })).text(),
        "updated notes",
      );

      const otherCookie = await login(bob);
      for (const url of [`/task/${taskId}/photo`, attachmentUrl]) {
        assert.equal((await request(url, { cookie: otherCookie })).status, 404);
      }
    },
  );

  it(
    "removes a pending task's saved screenshot without completing it",
    async () => {
      const cookie = await login(alice);
      const task = seed({
        deadline: new Date(0),
        photo: { contentType: "image/gif" },
      });

      const remove = {
        removePhoto: "1",
        version: "0",
      };

      assert.equal((await completeTask(cookie, remove)).status, 303);
      assert.equal(task.photo, undefined);
      assert.equal(task.is_done, false);
      assert.equal(task.complete_date, undefined);
      assert.equal(task.memo, undefined);
      assert.equal(writes, 1);

      const missing = await completeTask(cookie, {
        ...remove,
        version: String(task.__v),
      });

      assert.ok(missing.status >= 400 && missing.status < 500);
      assert.equal(writes, 1);
    },
  );

  it(
    "requires confirmation before removing a completed task's screenshot",
    async () => {
      const cookie = await login(alice);
      const photo = {
        contentType: "image/gif",
        data: gif,
      };

      const task = seed({
        is_done: true,
        __v: 2,
        complete_date: new Date(),
        completion_deadline: new Date(0),
        memo: "종료 기록",
        photo,
        commits: [savedCommit],
        attachment: { filename: "proof.txt" },
      });

      const fields = {
        version: "2",
        removePhoto: "1",
        confirmReopen: "1",
      };

      for (const overrides of [
        { confirmReopen: "" },
        { confirmReopen: "yes" },
        { removePhoto: "no" },
      ]) {
        const response = await saveEvidence(cookie, {
          ...fields,
          ...overrides,
        });

        assert.ok(response.status >= 400 && response.status < 500);
      }

      const body = new FormData();
      body.set("_csrf", csrf);
      for (const [key, value] of Object.entries(fields)) body.set(key, value);
      const submit = () =>
        request(`/task/${taskId}/complete?_method=PUT`, {
          cookie,
          method: "POST",
          body,
        });

      body.delete("confirmReopen");
      const unconfirmed = await submit();
      assert.ok(unconfirmed.status >= 400 && unconfirmed.status < 500);
      body.set("confirmReopen", "1");
      for (const key of ["removePhoto", "confirmReopen"]) {
        body.append(key, "1");
        assert.equal((await submit()).status, 400);
        body.set(key, "1");
      }

      body.set("photo", new Blob([gif], { type: "image/gif" }), "new.gif");
      assert.equal((await submit()).status, 400);
      const stale = await saveEvidence(cookie, {
        ...fields,
        version: "1",
      });

      assert.equal(stale.status, 409);
      assert.equal(task.photo, photo);
      assert.equal(task.is_done, true);
      assert.equal(writes, 0);

      assert.equal((await saveEvidence(cookie, fields)).status, 303);
      assert.equal(task.is_done, false);
      assert.equal(task.photo, undefined);
      assert.equal(task.complete_date, undefined);
      assert.equal(task.completion_deadline, undefined);
      assert.equal(task.memo, "종료 기록");
      assert.equal(task.attachment.filename, "proof.txt");
      assert.deepEqual(task.commits, [savedCommit]);
      assert.equal(writes, 1);

      const noPhoto = seed({
        is_done: true,
        __v: 2,
        memo: "이전 완료 기록",
      });

      const missing = await saveEvidence(cookie, fields);

      assert.ok(missing.status >= 400 && missing.status < 500);
      assert.equal(noPhoto.is_done, true);
      assert.equal(writes, 1);
    },
  );

  it(
    "removes a completed task's file only with valid remaining evidence",
    async () => {
      const cookie = await login(alice);
      const completedAt = new Date("2026-12-01");
      const task = seed({
        is_done: true,
        complete_date: completedAt,
        photo: { contentType: "image/gif" },
        attachment: { filename: "proof.txt" },
      });

      const page = await request(`/task/${taskId}/complete`, { cookie });

      assert.equal(page.status, 200);
      assert.match(await page.text(), /첨부 파일 제거/);
      const remove = { removeAttachment: "1" };

      assert.equal((await saveEvidence(cookie, remove)).status, 400);
      task.commits = [savedCommit];

      const body = new FormData();
      body.append("_csrf", csrf);
      body.append("removeAttachment", "1");
      body.append("removeAttachment", "1");
      const submit = () =>
        request(`/task/${taskId}/complete?_method=PUT`, {
          cookie,
          method: "POST",
          body,
        });

      assert.equal((await submit()).status, 400);
      body.set("removeAttachment", "invalid");
      assert.equal((await submit()).status, 400);
      body.set("removeAttachment", "1");
      body.set("attachment", new Blob(["replacement"]), "new.txt");
      assert.equal((await submit()).status, 400);
      assert.equal(task.attachment.filename, "proof.txt");
      assert.equal(writes, 0);

      assert.equal((await saveEvidence(cookie, remove)).status, 303);
      assert.equal(task.attachment, undefined);
      assert.equal(task.photo.contentType, "image/gif");
      assert.deepEqual(task.commits, [savedCommit]);
      assert.equal(task.is_done, true);
      assert.equal(task.complete_date, completedAt);
      assert.equal(writes, 1);
      const download = await request(`/task/${taskId}/attachment`, { cookie });

      assert.equal(download.status, 404);
    },
  );

  it(
    "rejects invalid fields, unlisted commits and invalid IDs without a write",
    async () => {
      const cookie = await login(alice);
      seed();
      for (const fields of [
        { title: " " },
        { deadline: "2026-12-11T00:00" },
      ]) {
        assert.equal((await updateTask(cookie, fields)).status, 400);
      }

      for (const fields of [
        { memo: "a".repeat(501) },
        {
          commits: "2".repeat(40),
          branch: "main",
          memo: "작업 결과",
        },
      ]) {
        const response = await completeTask(cookie, fields);
        assert.equal(response.status, 400);
        const expectedError = fields.commits ? /브랜치의 커밋/ : /메모/;
        assert.match(await response.text(), expectedError);
      }

      assert.equal((await request("/task/invalid", { cookie })).status, 404);
      assert.equal(
        (await request("/project/invalid/task", { cookie })).status,
        404,
      );

      assert.equal(writes, 0);
    },
  );
});
