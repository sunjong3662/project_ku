import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import methodOverride from "method-override";
import mongoose from "mongoose";
import {
  parseProjectCreationForm,
} from "../dist/middlewares/project_form_parser.js";

import { projectRouter } from "../dist/routers/project_router.js";
import taskRouter from "../dist/routers/task_router.js";
import Project from "../dist/models/project_model.js";
import Task from "../dist/models/task_model.js";
import User from "../dist/models/user_model.js";
import Scrum from "../dist/models/scrum_model.js";

const userA = "507f1f77bcf86cd799439011";
const userB = "507f1f77bcf86cd799439012";
const missingUser = "507f1f77bcf86cd799439013";
const methods = [
  "find",
  "findOne",
  "create",
  "findOneAndUpdate",
  "findOneAndDelete",
];

const originalMethods = Object.fromEntries(
  methods.map((method) => [method, Project[method]]),
);

const originalFindTasks = Task.find;
const originalDeleteTasks = Task.deleteMany;
const originalFindScrums = Scrum.find;
const defaultPlan = "Sketch home page";
const weekMs = 7 * 24 * 60 * 60 * 1000;
let legacyReports;
let activeSession;
const originalDeleteScrums = Scrum.deleteMany;
const originalTransaction = Project.db.transaction;
let taskRows;
const originalFindUser = User.findById;
let server, baseUrl, store, records, calls, failingMethod;
let taskQueries, renderedProjectList;
let taskQueries, renderedProjectList;

function plannedTasks(id, week) {
  return [...taskRows.values()].filter(
    (task) => String(task.project_id) === id && task.scrum_week === week,
  return [...taskRows.values()].filter(
    (task) => String(task.project_id) === id && task.scrum_week === week,
  );
}

function matching(filter) {
  const matches = (record, query) =>
    Object.entries(query).every(([key, value]) =>
      key === "$or"
        ? value.some((part) => matches(record, part))
        : Array.isArray(record[key])
          ? record[key].some((item) => String(item) === String(value))
          : String(record[key]) === String(value),
    );

  return [...records.values()].filter((record) => matches(record, filter));
}

function assertTransaction(options) {
  assert.ok(activeSession, "Expected an active transaction");
  assert.equal(options.session, activeSession);
}

function installTaskMocks(t) {
  t.mock.method(Task, "insertMany", async (rows, options) => {
    assertTransaction(options);
    recordCall("insertTasks", rows);
    for (const values of rows) {
      if (failingMethod === "secondWeekTask" && values.scrum_week === 2) {
        throw new Error("Second week task insertion failed");
      }

      const task = new Task(values);
      await task.validate();
      taskRows.set(String(task._id), task.toObject());
    }
  });

  t.mock.method(
    Project.db.collection("scrums"),
    "deleteMany",
    async (filter, options) => {
      assert.ok(filter.project_id instanceof mongoose.Types.ObjectId);

      assertTransaction(options);
    },
  );

  const reports = Project.db.collection("scrumweeks");
  t.mock.method(reports, "deleteMany", async (filter, options) => {
    assert.ok(filter.project_id instanceof mongoose.Types.ObjectId);

    assertTransaction(options);
    recordCall("deleteLegacyReports", filter);
    for (const [key, report] of legacyReports) {
      if (report.project_id.equals(filter.project_id)) {
        legacyReports.delete(key);
      }
    }
  });
}

function recordCall(method, filter) {
  calls.push({
    method,
    filter,
  });

  if (method === failingMethod)
    throw new Error("synthetic-private-database-detail");
}

function seed(owner = userA, title = "Owner project", createdAt = new Date()) {
  const record = {
    _id: new mongoose.Types.ObjectId(),
    owner_id: new mongoose.Types.ObjectId(owner),
    title,
    description: "Project description",
    git_repo: "example/project",
    created_at: createdAt,
    updated_at: createdAt,
  };

  records.set(String(record._id), record);
  return record;
}

function seedProgressTasks(project, completions) {
  for (const isDone of completions) {
    const taskId = new mongoose.Types.ObjectId();
    taskRows.set(String(taskId), {
      _id: taskId,
      project_id: project._id,
      is_done: isDone,
    });
  }
}

async function request(path, { cookie, form, json, ...options } = {}) {
  const headers = {
    ...options.headers,
    ...(cookie ? { cookie } : {}),
  };

  let body;
  if (form !== undefined) {
    body = new URLSearchParams();
    for (const [field, value] of Object.entries(form)) {
      const entries = Array.isArray(value) ? value : [value];
      for (const entry of entries) body.append(field, entry);
    }

    headers["content-type"] = "application/x-www-form-urlencoded";
  }

  if (json !== undefined) {
    body = JSON.stringify(json);
    headers["content-type"] = "application/json";
  }

  return fetch(`${baseUrl}${path}`, {
    ...options,
    headers,
    body,
    redirect: "manual",
  });
}

async function login(userId = userA) {
  const response = await request("/__test/login", {
    method: "POST",
    json: { userId },
  });

  assert.equal(response.status, 204);
  return response.headers
    .getSetCookie()
    .find((value) => value.startsWith("projectku.test.sid="))
    ?.split(";", 1)[0];
  return response.headers
    .getSetCookie()
    .find((value) => value.startsWith("projectku.test.sid="))
    ?.split(";", 1)[0];
}

async function authenticated(userId = userA) {
  const cookie = await login(userId);
  const response = await request("/project", { cookie });

  assert.equal(response.status, 200);

  const html = await response.text();
  const input = [...html.matchAll(/<input\b[^>]*>/gi)]
    .map(([value]) => value)
  const input = [...html.matchAll(/<input\b[^>]*>/gi)]
    .map(([value]) => value)
    .find((value) => /\bname=["']_csrf["']/i.test(value));

  const csrf = input?.match(/\bvalue=["']([^"']+)["']/i)?.[1];

  assert.match(csrf ?? "", /^[a-f0-9]{64}$/);
  return {
    cookie,
    csrf,
  };
}

async function create(auth, values = {}) {
  const response = await request("/project", {
    cookie: auth.cookie,
    method: "POST",
    form: {
      _csrf: auth.csrf,
      title: "New project",
      description: "",
      totalWeeks: "1",
      weekPlan1: defaultPlan,
      ...values,
    },
  });

  assert.equal(response.status, 303);

  const location = response.headers.get("location");

  assert.match(location, /^\/project\/[a-f0-9]{24}\?created=1$/);
  return {
    response,
    location,
    id: location.match(/\/project\/([a-f0-9]{24})/)[1],
  };
}

describe("Project CRUD", { concurrency: false }, () => {
  beforeEach(async (t) => {
    records = new Map();
    calls = [];
    taskQueries = [];
    renderedProjectList = undefined;
    failingMethod = undefined;
    User.findById = (id) => ({
      select: () => ({
        lean: async () =>
    records = new Map();
    calls = [];
    taskQueries = [];
    renderedProjectList = undefined;
    failingMethod = undefined;
    User.findById = (id) => ({
      select: () => ({
        lean: async () =>
          [userA, userB].includes(String(id))
            ? {
                _id: new mongoose.Types.ObjectId(id),
                name: String(id) === userA ? "User A" : "User B",
                discord_id: "123456789012345678",
                avatar: null,
              }
            ? {
                _id: new mongoose.Types.ObjectId(id),
                name: String(id) === userA ? "User A" : "User B",
                discord_id: "123456789012345678",
                avatar: null,
              }
            : null,
      }),
    });

    Project.find = (filter) => ({
      sort: (order) => ({
        lean: async () => {
          recordCall("find", filter);
          return matching(filter).sort(
            (left, right) =>
              (left.created_at - right.created_at) * order.created_at,
          );
        },
      }),
    });

    Project.findOne = (filter) => {
      const find = async () => {
        recordCall("findOne", filter);
        return matching(filter)[0] ?? null;
      };

      return {
        lean: find,
        then: (resolve, reject) => find().then(resolve, reject),
      };
    };

    Project.create = async ([values], options) => {
      assertTransaction(options);
      recordCall("create", values);
      const document = new Project(values);
      await document.validate();
      const record = {
        ...seed(String(values.owner_id), values.title, values.created_at),
        ...values,
        custom_fields: document.toObject({ flattenMaps: true }).custom_fields,
      };

      records.set(String(record._id), record);
      return [record];
    };

    Project.findOneAndUpdate = async (filter, update) => {
      recordCall("findOneAndUpdate", filter);
      const record = matching(filter)[0];
      if (!record) return null;
      Object.assign(record, update.$set, { updated_at: new Date() });
      for (const key of Object.keys(update.$unset ?? {})) delete record[key];
      return record;
    };

    Project.findOneAndDelete = async (filter) => {
      recordCall("findOneAndDelete", filter);
      const record = matching(filter)[0];
      if (record) records.delete(String(record._id));
      return record ?? null;
    };

    legacyReports = new Map();
    taskRows = new Map();
    Task.find = (filter) => {
      const query = { filter };
      taskQueries.push(query);
      return {
        select(fields) {
          query.fields = fields;
          const keys = ["_id", ...fields.split(" ")];
          const ids = (filter.project_id.$in ?? [filter.project_id]).map(
            String,
          );

          const lean = async () =>
            [...taskRows.values()]
              .filter((task) => ids.includes(String(task.project_id)))
              .map((task) =>
                Object.fromEntries(keys.map((key) => [key, task[key]])),
              );

          return {
            lean,
            sort: () => ({ lean }),
          };
        },
      };
    };

    Project.db.transaction = async (operation) => {
      const snapshot = (rows) =>
        new Map([...rows].map(([id, row]) => [id, { ...row }]));

      const projectsBefore = snapshot(records);
      const tasksBefore = snapshot(taskRows);
      const reportsBefore = snapshot(legacyReports);
      activeSession = { testTransaction: true };
      try {
        return await operation(activeSession);
      } catch (error) {
        records = projectsBefore;
        taskRows = tasksBefore;
        legacyReports = reportsBefore;
        throw error;
      } finally {
        activeSession = undefined;
      }
    };

    installTaskMocks(t);
    Task.deleteMany = async (filter, { session }) => {
      assert.ok(session.testTransaction);

      recordCall("deleteTasks", filter);
      for (const [key, task] of taskRows) {
        if (String(task.project_id) === String(filter.project_id))
          taskRows.delete(key);
      }
    };

    store = new session.MemoryStore();
    const app = express();
    app.set("view engine", "ejs");
    app.set("views", fileURLToPath(new URL("../views", import.meta.url)));
    app.post("/project", parseProjectCreationForm);
    app.use(
      express.urlencoded({
        extended: false,
        limit: "16kb",
      }),
    );

    app.use(express.json({ limit: "16kb" }));
    app.use(methodOverride("_method"));
    app.use((req, res, next) => {
      res.locals.currentUser = null;
      res.locals.csrfToken = "";
      const render = res.render;
      res.render = function (view, ...args) {
        if (view === "projects/index") renderedProjectList = args[0];
        return render.call(this, view, ...args);
      };

      next();
    });

    app.use(
      session({
        name: "projectku.test.sid",
        secret: "isolated-project-test-secret",
        store,
        resave: false,
        saveUninitialized: false,
        cookie: {
          httpOnly: true,
          sameSite: "lax",
        },
      }),
    );

    // This route exists only in the test harness, never in the production app.
    app.post("/__test/login", (req, res, next) => {
      req.session.userId = req.body.userId;
      req.session.save((error) => (error ? next(error) : res.sendStatus(204)));
      req.session.save((error) => (error ? next(error) : res.sendStatus(204)));
    });

    app.use(projectRouter);
    app.use(taskRouter);
    app.use((err, req, res, next) => {
      res.status(500).render("error", {
        title: "Error",
        statusCode: 500,
        message: "Request failed",
      });
    });

    server = await new Promise((resolve, reject) => {
      const listener = app.listen(0, "127.0.0.1", (error) =>
        error ? reject(error) : resolve(listener),
      );
      const listener = app.listen(0, "127.0.0.1", (error) =>
        error ? reject(error) : resolve(listener),
      );
    });

    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  afterEach(async () => {
    for (const method of methods) Project[method] = originalMethods[method];
    Task.find = originalFindTasks;
    Task.deleteMany = originalDeleteTasks;
    Scrum.deleteMany = originalDeleteScrums;
    Scrum.find = originalFindScrums;
    Project.db.transaction = originalTransaction;
    User.findById = originalFindUser;
    if (server) {
      server.closeAllConnections();
      await new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );

      server = undefined;
    }

    store.clear();
  });

  it(
    "redirects every anonymous project route before any database project " +
      "access",
    async () => {
      const id = String(seed()._id);
      for (const [method, path] of [
        ["GET", "/projects"],
        ["GET", "/project"],
        ["GET", `/project/${id}`],
        ["GET", `/project/${id}/edit`],
        ["GET", `/project/${id}/github`],
        ["POST", "/project"],
        ["PUT", `/project/${id}`],
        ["DELETE", `/project/${id}`],
      ]) {
        const response = await request(path, { method });

        assert.equal(response.status, 302, `${method} ${path}`);
        assert.equal(response.headers.get("location"), "/login");
      }

      assert.equal(calls.length, 0);
      assert.equal(records.size, 1);
    },
  );

  it(
    "rejects malformed and removed users instead of preserving a " +
      "logged-in session",
    async () => {
      for (const userId of ["not-an-object-id", missingUser]) {
        const cookie = await login(userId);
        const response = await request("/projects", { cookie });

        assert.equal(response.status, 302);
        assert.equal(response.headers.get("location"), "/login");

        const sessions = await new Promise((resolve, reject) =>
          store.all((error, value) => (error ? reject(error) : resolve(value))),
        );

        assert.ok(
          Object.values(sessions).every((value) => value.userId !== userId),
        );
      }

      assert.equal(calls.length, 0);
    },
  );

  it(
    "lists only the current owner's projects, newest first, and handles " +
      "an empty list",
    async () => {
      const auth = await authenticated();

      assert.equal(
        (await request("/projects", { cookie: auth.cookie })).status,
        200,
      );

      seed(userA, "OLDER_OWN_PROJECT", new Date("2025-01-01"));
      seed(userA, "NEWER_OWN_PROJECT", new Date("2026-01-01"));
      seed(userB, "PRIVATE_OTHER_PROJECT");
      const response = await request("/projects", { cookie: auth.cookie });
      const html = await response.text();

      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.ok(
        html.includes("OLDER_OWN_PROJECT") &&
          html.includes("NEWER_OWN_PROJECT"),
      );

      assert.ok(
        html.indexOf("NEWER_OWN_PROJECT") < html.indexOf("OLDER_OWN_PROJECT"),
      );

      assert.ok(!html.includes("PRIVATE_OTHER_PROJECT"));
    },
  );

  it(
    "shows independent task progress for owned and joined projects only",
    async () => {
      const auth = await authenticated();
      const fixtures = [
        {
          project: seed(userA, "PROGRESS_EMPTY"),
          completions: [],
          percent: 0,
        },
        {
          project: seed(userA, "PROGRESS_PENDING"),
          completions: [false, false],
          percent: 0,
        },
        {
          project: seed(userA, "PROGRESS_THIRD"),
          completions: [true, false, false],
          percent: 33,
        },
        {
          project: seed(userB, "PROGRESS_JOINED"),
          completions: [true, true, false],
          percent: 67,
        },
        {
          project: seed(userA, "PROGRESS_COMPLETE"),
          completions: [true, true, true],
          percent: 100,
        },
      ];

      fixtures[3].project.members = [new mongoose.Types.ObjectId(userA)];
      for (const { project, completions } of fixtures)
        seedProgressTasks(project, completions);

      const outsider = seed(userB, "PRIVATE_PROGRESS_PROJECT");
      seedProgressTasks(outsider, [true, true, true, true]);

      const response = await request("/projects", { cookie: auth.cookie });
      const html = await response.text();

      assert.equal(response.status, 200);
      assert.ok(!html.includes(outsider.title));

      const visible = new Map(
        renderedProjectList.projects.map((project) => [
          String(project._id),
          project,
        ]),
      );

      assert.equal(visible.size, fixtures.length);
      assert.ok(!visible.has(String(outsider._id)));

      const rows = [
        ...html.matchAll(/<article\b[^>]*>[\s\S]*?<\/article>/g),
      ].map(([row]) => row);

      for (const { project, completions, percent } of fixtures) {
        const row = rows.find((row) =>
          row.includes(`href="/project/${project._id}"`),
        );

        assert.ok(row);

        const completed = completions.filter(Boolean).length;

        assert.deepEqual(visible.get(String(project._id)).progress, {
          total: completions.length,
          completed,
          percent,
        });

        if (completions.length > 0 && completed === completions.length) {
          assert.match(
            row,
            new RegExp(`title="${completed} / ${completions.length}개 완료"`),
          );

          assert.match(
            row,
            /<span\b[^>]*aria-hidden="true"[^>]*>\s*✓\s*<\/span>/,
          );

          assert.match(row, /<\/span>\s*완료\s*<\/span>/);
          assert.doesNotMatch(row, /role="progressbar"/);
          assert.doesNotMatch(row, /100%/);
        } else {
          assert.doesNotMatch(row, /모든 작업\s*<\/span>\s*완료/);
          const progressText = new RegExp(
            `<span\\b[^>]*>\\s*${percent}%\\s*</span>`,
          );

          assert.match(row, progressText);
          assert.match(
            row,
            new RegExp(
              `aria-label="${project.title}[^\"]*"[^>]+aria-valuenow="${percent}"`,
            ),
          );
        }
      }

      assert.equal(taskQueries.length, 1);
      assert.equal(taskQueries[0].fields, "project_id is_done");
      assert.deepEqual(
        taskQueries[0].filter.project_id.$in.map(String).sort(),
        fixtures.map(({ project }) => String(project._id)).sort(),
      );
    },
  );

  it(
    "fetches task progress once for only the nine projects on the " +
      "current search page",
    async () => {
      const auth = await authenticated();
      const projects = Array.from({ length: 23 }, (_, index) => {
        const project = seed(
          userA,
          `LIST_PROGRESS_${String(index + 1).padStart(2, "0")}`,
          new Date(2026, 0, index + 1),
        );

        seedProgressTasks(project, [true, false, false]);
        return project;
      });

      seedProgressTasks(seed(userA, "OTHER_SEARCH_RESULT"), [true]);
      seedProgressTasks(seed(userB, "LIST_PROGRESS_PRIVATE"), [true]);

      const response = await request(
        "/projects?q=LIST_PROGRESS_&sort=oldest&page=2",
        { cookie: auth.cookie },
      );

      const html = await response.text();

      assert.equal(response.status, 200);
      assert.equal(renderedProjectList.page, 2);
      assert.equal(renderedProjectList.resultCount, 23);

      const expected = projects.slice(9, 18);

      assert.deepEqual(
        renderedProjectList.projects.map((project) => String(project._id)),
        expected.map((project) => String(project._id)),
      );

      for (const project of expected) {
        assert.ok(html.includes(`href="/project/${project._id}"`));
      }

      for (const project of [...projects.slice(0, 9), ...projects.slice(18)]) {
        assert.ok(!html.includes(`href="/project/${project._id}"`));
      }

      assert.ok(
        renderedProjectList.projects.every(
          (project) =>
            project.progress.total === 3 &&
            project.progress.completed === 1 &&
            project.progress.percent === 33,
        ),
      );

      assert.equal(taskQueries.length, 1);
      assert.equal(taskQueries[0].fields, "project_id is_done");
      assert.deepEqual(Object.keys(taskQueries[0].filter), ["project_id"]);
      assert.deepEqual(Object.keys(taskQueries[0].filter.project_id), ["$in"]);
      assert.deepEqual(
        taskQueries[0].filter.project_id.$in.map(String),
        expected.map((project) => String(project._id)),
      );
    },
  );

  it(
    "skips task progress queries for an empty accessible list or empty " +
      "search results",
    async () => {
      const auth = await authenticated();
      seedProgressTasks(seed(userB, "PRIVATE_PROGRESS_PROJECT"), [true]);
      const empty = await request("/projects", { cookie: auth.cookie });

      assert.equal(empty.status, 200);

      await empty.text();

      assert.deepEqual(renderedProjectList.projects, []);
      assert.equal(renderedProjectList.totalCount, 0);
      assert.equal(taskQueries.length, 0);

      seedProgressTasks(seed(userA, "OWN_PROGRESS_PROJECT"), [true, false]);
      const search = await request(
        "/projects?q=MISSING_PROGRESS_PROJECT",
        { cookie: auth.cookie },
      );

      assert.equal(search.status, 200);

      await search.text();

      assert.deepEqual(renderedProjectList.projects, []);
      assert.equal(renderedProjectList.totalCount, 1);
      assert.equal(renderedProjectList.resultCount, 0);
      assert.equal(taskQueries.length, 0);
    },
  );

  it(
    "renders only validated Discord avatars beside the current user's name",
    async () => {
      const auth = await authenticated();
      const profile = {
        _id: new mongoose.Types.ObjectId(userA),
        name: "User A",
        discord_id: "123456789012345678",
        avatar: "a_1269e74af4df7417b13759eae50c83dc",
      };

      User.findById = () => ({ select: () => ({ lean: async () => profile }) });
      const animated = await (
        await request("/projects", { cookie: auth.cookie })
      ).text();

      assert.ok(
        animated.includes(
          'src="https://cdn.discordapp.com/avatars/123456789012345678/a_1269e74af4df7417b13759eae50c83dc.gif?size=64"',
        ),
      );

      assert.ok(animated.includes('width="28" height="28"'));
      assert.ok(animated.includes('referrerpolicy="no-referrer"'));
      assert.ok(animated.includes("User A님"));
      assert.match(
        animated,
        /<button[^>]+id="accountMenuButton"[^>]+data-bs-toggle="menu"[^>]+aria-expanded="false"/,
      );

      const menu = animated.match(
        /<form action="\/logout" method="post"[^>]*\bid="accountMenu"[^>]*>([\s\S]*?)<\/form>/,
      )?.[1];

      assert.ok(menu);
      assert.match(menu, /<a[^>]+href="\/profile"[^>]*>내 프로필<\/a>/);
      assert.ok(menu.includes(`name="_csrf" value="${auth.csrf}"`));
      assert.match(menu, /<button[^>]+type="submit"[^>]*>로그아웃<\/button>/);

      profile.avatar = "https://example.invalid/avatar.php";
      const rejected = await (
        await request("/projects", { cookie: auth.cookie })
      ).text();

      assert.ok(!rejected.includes("example.invalid"));
      assert.ok(!rejected.includes("data-profile-avatar"));
      assert.match(rejected, /<span\s*>\s*U\s*<\/span>/);
    },
  );

  it("shows the Korean start date on the list and detail pages", async () => {
    const auth = await authenticated();
    const start = new Date("2026-05-01T16:00:00Z");
    const project = seed(userA, "Start date", start);
    project.updated_at = new Date("2026-05-20T04:00:00Z");
    const legacy = seed(userA, "No timestamp");
    delete legacy.created_at;

    const list = await request("/projects", { cookie: auth.cookie });
    assert.equal(list.status, 200);

    const listHtml = await list.text();
    const legacyStart = legacy._id.getTimestamp();
    const dateOptions = { timeZone: "Asia/Seoul" };
    const legacyDate = legacyStart.toLocaleDateString("ko-KR", dateOptions);

    for (const [item, timestamp, date] of [
      [project, start, "2026. 5. 2."],
      [legacy, legacyStart, legacyDate],
    ]) {
      const url = `/project/${item._id}`;
      const response = await request(url, { cookie: auth.cookie });
      assert.equal(response.status, 200);

      const expected = `<time datetime="${timestamp.toISOString()}"> ${date}`;
      for (const html of [listHtml, await response.text()]) {
        assert.ok(html.replace(/\s+/g, " ").includes(expected));
        assert.ok(html.includes("시작일"));
        assert.doesNotMatch(html, /작성일|최종 수정/);
      }
    }
  });

  it("shows project-wide progress and both empty weekly lists", async (t) => {
  it("shows project-wide progress and both empty weekly lists", async (t) => {
    t.mock.timers.enable({
      apis: ["Date"],
      now: Date.parse("2026-12-09T12:00:00+09:00"),
    });

    const auth = await authenticated();
    const project = seed(userA, "Progress project");
    const url = `/project/${project._id}`;
    const empty = await (await request(url, { cookie: auth.cookie })).text();

    assert.ok(empty.includes("이번 주 작업이 없습니다."));
    assert.ok(empty.includes("다음 주 작업이 없습니다."));
    assert.ok(!empty.includes('role="progressbar"'));

    const first = {
      _id: new mongoose.Types.ObjectId(),
      project_id: project._id,
      title: "First task",
      deadline: new Date("2026-12-09"),
      is_done: true,
      complete_date: new Date("2026-12-08"),
    };

    const second = {
      ...first,
      _id: new mongoose.Types.ObjectId(),
      title: "Second task",
      is_done: false,
    };

    taskRows.set("first", first);
    taskRows.set("second", second);
    taskRows.set("unrelated", {
      ...first,
      _id: new mongoose.Types.ObjectId(),
      project_id: new mongoose.Types.ObjectId(),
    });

    const half = await (await request(url, { cookie: auth.cookie })).text();

    assert.match(half, /role="progressbar"[^>]+aria-valuenow="50"/);
    assert.ok(half.includes("First task") && half.includes("Second task"));

    second.is_done = true;
    const complete = await (await request(url, { cookie: auth.cookie })).text();

    assert.match(complete, /role="progressbar"[^>]+aria-valuenow="100"/);
  });

  it("rolls both weekly task lists forward at Korean midnight", async (t) => {
    const boundary = Date.parse("2026-12-16T00:00:00+09:00");
    t.mock.timers.enable({
      apis: ["Date"],
      now: boundary - 1,
    });

    const auth = await authenticated();
    const createdAt = new Date("2026-12-09T18:42:00+09:00");
    const project = seed(userA, "Week view", createdAt);
    project.total_weeks = 3;
    const url = `/project/${project._id}`;

    function addTask(title, deadline, fields = {}) {
      taskRows.set(title, {
        _id: new mongoose.Types.ObjectId(),
        project_id: project._id,
        title,
        deadline: new Date(deadline),
        is_done: false,
        ...fields,
      });
    }

    addTask("First weekly plan", boundary, { scrum_week: 1 });
    addTask("Second weekly plan", boundary - 1, { scrum_week: 2 });
    addTask("Before rollover", boundary - 1, { is_done: true });
    addTask("At rollover", boundary, { scrum_week: null });
    addTask("Third weekly plan", boundary + weekMs, { scrum_week: 3 });
    addTask("After planned weeks", boundary + 2 * weekMs);
    addTask("Other project task", boundary, { project_id: seed(userB)._id });

    async function checkWeeklyTasks(currentTitles, nextTitles) {
      const response = await request(url, { cookie: auth.cookie });

      assert.equal(response.status, 200);

      const html = await response.text();
      const heading = /<h2\b[^>]*>\s*이번 주 스크럼\s*<\/h2>/;
      const group =
        /<h3\b[^>]*>\s*(이번 주 작업|다음 주 작업)([\s\S]*?)<\/section>/g;

      const groups = Array.from(html.matchAll(group));

      assert.match(html, heading);
      assert.deepEqual(
        groups.map((match) => match[1]),
        ["이번 주 작업", "다음 주 작업"],
      );

      const [current, next] = groups.map((match) => match[2]);
      const links = current.matchAll(/href="\/task\/([^"]+)"/g);
      const displayed = Array.from(links, (match) => match[1]);
      const ids = currentTitles.map((title) => String(taskRows.get(title)._id));

      assert.ok(current.includes(`${currentTitles.length}개`));
      assert.deepEqual(displayed.sort(), ids.sort());
      assert.ok(next.includes(`${nextTitles.length}개`));
      assert.doesNotMatch(next, /<a\b|\blist-group-item\b/);

      if (nextTitles.length) {
        const lists = [...next.matchAll(/<ul\b[^>]*>([\s\S]*?)<\/ul>/g)];
        assert.equal(lists.length, 1);

        const items = lists[0][1].matchAll(/<li\b[^>]*>([^<]*)<\/li>/g);
        const titles = Array.from(items, (match) => match[1].trim());
        assert.deepEqual(titles.sort(), [...nextTitles].sort());
      } else {
        assert.ok(next.includes("다음 주 작업이 없습니다."));
      }

      assert.ok(html.includes(`href="${url}/tasks"`));
      assert.match(html, /role="progressbar"[^>]+aria-valuenow="17"/);
      return current;
    }

    const firstWeek = ["First weekly plan", "Before rollover"];
    const secondWeek = ["Second weekly plan", "At rollover"];
    const current = await checkWeeklyTasks(firstWeek, secondWeek);
    const all = await request(url + "/tasks", { cookie: auth.cookie });
    assert.equal(all.status, 200);

    for (const [html, title] of [
      [current, firstWeek[0]],
      [await all.text(), secondWeek[0]],
    ]) {
      const task = taskRows.get(title);
      const date = task.deadline.toLocaleString("ko-KR", {
        timeZone: "Asia/Seoul",
      });

      const rows = html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g);
      const row = Array.from(rows).find(([, body]) =>
        body.includes(`href="/task/${task._id}"`),
      );

      assert.ok(row, title);
      assert.match(row[1], /미완료/);
      assert.ok(row[1].includes(date));
    }

    t.mock.timers.setTime(boundary);
    await checkWeeklyTasks(secondWeek, ["Third weekly plan"]);

    t.mock.timers.setTime(boundary + weekMs);
    await checkWeeklyTasks(["Third weekly plan"], ["After planned weeks"]);

    t.mock.timers.setTime(boundary + 2 * weekMs);
    await checkWeeklyTasks(["After planned weeks"], []);
  });

  it(
    "creates, reads, edits and deletes one project through real HTTP routes",
    async () => {
      const auth = await authenticated();
      const { id, location } = await create(auth, {
        title: "  First project  ",
        description: "  First description  ",
      });

      assert.equal(records.get(id).title, "First project");
      assert.equal(records.get(id).description, "First description");
      assert.equal(String(records.get(id).owner_id), userA);

      taskRows.set("own", {
        _id: new mongoose.Types.ObjectId(),
        project_id: id,
        title: "My task",
        deadline: new Date(),
      });

      const otherId = seed(userB)._id;
      taskRows.set("other", { project_id: otherId });
      legacyReports.set("own", { project_id: records.get(id)._id });
      legacyReports.set("other", { project_id: otherId });
      const detail = await request(location, { cookie: auth.cookie });

      assert.equal(detail.status, 200);
      assert.ok((await detail.text()).includes("First project"));
      assert.equal(
        (await request(`/project/${id}/edit`, { cookie: auth.cookie })).status,
        200,
      );

      const updated = await request(`/project/${id}`, {
        cookie: auth.cookie,
        method: "PUT",
        form: {
          _csrf: auth.csrf,
          title: "Updated project",
          description: "Updated description",
          git_repo: "example/repo",
        },
      });

      assert.equal(updated.status, 303);
      assert.equal(updated.headers.get("location"), `/project/${id}?updated=1`);
      assert.equal(records.get(id).title, "Updated project");

      const deleted = await request(`/project/${id}`, {
        cookie: auth.cookie,
        method: "DELETE",
        form: { _csrf: auth.csrf },
      });

      assert.equal(deleted.status, 303);
      assert.equal(deleted.headers.get("location"), "/projects?deleted=1");
      assert.ok(!records.has(id));
      assert.deepEqual([...taskRows.keys()], ["other"]);
      assert.deepEqual([...legacyReports.keys()], ["other"]);
      assert.equal(
        (await request(`/project/${id}`, { cookie: auth.cookie })).status,
        404,
      );
    },
  );

  it(
    "searches names and descriptions literally without exposing another " +
      "owner's projects",
    async () => {
      const auth = await authenticated();
      const first = seed(userA, "Alpha project");
      first.description = "로그인 화면 정리";
      seed(userA, "C++ (초안)");
      const privateProject = seed(userB, "PRIVATE_OTHER_PROJECT");
      privateProject.description = "only-other";

      const description = await request(
        `/projects?q=${encodeURIComponent("로그인")}`,
        { cookie: auth.cookie },
      );

      const descriptionHtml = await description.text();

      assert.equal(description.status, 200);
      assert.ok(descriptionHtml.includes("Alpha project"));
      assert.ok(!descriptionHtml.includes("C++ (초안)"));

      const literal = await request(
        `/projects?q=${encodeURIComponent("c++ (초안)")}`,
        { cookie: auth.cookie },
      );

      const literalHtml = await literal.text();

      assert.equal(literal.status, 200);
      assert.ok(literalHtml.includes("C++ (초안)"));
      assert.ok(literalHtml.includes("검색 결과 1개 · 전체 2개"));

      const missing = await request(
        `/projects?q=only-other&owner_id=${userB}`,
        { cookie: auth.cookie },
      );

      const missingHtml = await missing.text();

      assert.equal(missing.status, 200);
      assert.ok(missingHtml.includes("검색한 프로젝트가 없어요."));
      assert.ok(!missingHtml.includes("PRIVATE_OTHER_PROJECT"));

      for (const call of calls.filter((call) => call.method === "find")) {
        assert.deepEqual(
          call.filter,
          { $or: [{ owner_id: userA }, { members: userA }] },
        );
      }
    },
  );

  it(
    "sorts by creation date or Korean title and ignores unknown sort options",
    async () => {
      const auth = await authenticated();
      seed(userA, "가나다 프로젝트", new Date("2026-01-01"));
      seed(userA, "라마바 프로젝트", new Date("2026-02-01"));
      const oldest = await (
        await request("/projects?sort=oldest", { cookie: auth.cookie })
      ).text();

      const title = await (
        await request("/projects?sort=title", { cookie: auth.cookie })
      ).text();

      const unknown = await (
        await request("/projects?sort=__proto__", { cookie: auth.cookie })
      ).text();

      assert.ok(
        oldest.indexOf("가나다 프로젝트") < oldest.indexOf("라마바 프로젝트"),
      );

      assert.ok(
        title.indexOf("가나다 프로젝트") < title.indexOf("라마바 프로젝트"),
      );

      assert.ok(
        unknown.indexOf("라마바 프로젝트") < unknown.indexOf("가나다 프로젝트"),
      );
    },
  );

  it(
    "paginates search results and preserves the search and sort in navigation",
    async () => {
      const auth = await authenticated();
      for (let index = 1; index <= 23; index++) {
        seed(
          userA,
          `ITEM_${String(index).padStart(2, "0")}`,
          new Date(2026, 0, index),
        );
      }

      seed(userB, "PRIVATE_OTHER_PROJECT");
      const response = await request(
        "/projects?q=ITEM_&sort=oldest&page=2",
        { cookie: auth.cookie },
      );

      const html = await response.text();

      assert.equal(response.status, 200);
      assert.ok(html.includes("ITEM_10") && html.includes("ITEM_18"));
      assert.ok(!html.includes("ITEM_09") && !html.includes("ITEM_19"));
      assert.ok(!html.includes("PRIVATE_OTHER_PROJECT"));
      assert.ok(html.includes("2 / 3 페이지"));

      const links = [...html.matchAll(/href="(\/projects\?[^\"]+)"/g)].map(
        (match) => new URL(match[1].replaceAll("&amp;", "&"), baseUrl),
      );

      assert.deepEqual(
        links.map((url) => url.searchParams.get("page")),
        ["1", "3"],
      );

      assert.ok(
        links.every(
          (url) =>
            url.searchParams.get("q") === "ITEM_" &&
            url.searchParams.get("sort") === "oldest",
        ),
      );

      for (const page of ["-1", "bad", "0"]) {
        const first = await (
          await request(`/projects?page=${page}`, { cookie: auth.cookie })
        ).text();

        assert.ok(first.includes("ITEM_23") && !first.includes("ITEM_14"));
        assert.ok(first.includes("1 / 3 페이지"));
      }

      const last = await (
        await request("/projects?page=999", { cookie: auth.cookie })
      ).text();

      assert.ok(last.includes("ITEM_05") && last.includes("ITEM_01"));
      assert.ok(!last.includes("ITEM_06"));
      assert.ok(last.includes("3 / 3 페이지"));
    },
  );

  it(
    "returns field-linked errors and retains entered values without " +
      "changing the project",
    async () => {
      const auth = await authenticated();
      const record = seed(userA, "Keep this title");
      const response = await request(`/project/${record._id}`, {
        cookie: auth.cookie,
        method: "PUT",
        form: {
          _csrf: auth.csrf,
          title: "",
          description: "내용은 그대로 남기기",
          git_repo: "invalid/repo/path",
        },
      });

      const html = await response.text();

      assert.equal(response.status, 400);
      assert.match(
        html,
        /id="projectTitle"[^>]*aria-invalid="true"[^>]*aria-describedby="titleHelp titleError"/,
      );

      assert.match(html, /<select id="git_repo"[^>]*aria-invalid="true"/);
      assert.ok(html.includes('href="#projectTitle"'));
      assert.ok(html.includes('href="#git_repo"'));
      assert.ok(html.includes("내용은 그대로 남기기"));
      assert.ok(html.includes('value="invalid/repo/path" selected'));
      assert.equal(records.get(String(record._id)).title, "Keep this title");
      assert.ok(!calls.some((call) => call.method === "findOneAndUpdate"));
    },
  );

  it(
    "hides another owner's project from detail, edit, update and delete",
    async () => {
      const record = seed(userA, "Owner-only title");
      const auth = await authenticated(userB);
      const id = String(record._id);
      for (const [method, path] of [
        ["GET", `/project/${id}`],
        ["GET", `/project/${id}/edit`],
        ["PUT", `/project/${id}`],
        ["DELETE", `/project/${id}`],
      ]) {
        const response = await request(path, {
          cookie: auth.cookie,
          method,
          ...(method === "GET"
            ? {}
            : {
                form: {
                  _csrf: auth.csrf,
                  title: "Stolen project",
                },
              }),
        });

        assert.equal(response.status, 404, method);
        assert.ok(!(await response.text()).includes("Owner-only title"));
      }

      assert.equal(records.get(id).title, "Owner-only title");
      assert.equal(String(records.get(id).owner_id), userA);
    },
  );

  it(
    "returns 404 for invalid and nonexistent project IDs on reads and writes",
    async () => {
      const auth = await authenticated();
      for (const id of ["invalid-id", "507f1f77bcf86cd799439099"]) {
        for (const method of ["GET", "PUT", "DELETE"]) {
          const response = await request(`/project/${id}`, {
            cookie: auth.cookie,
            method,
            ...(method === "GET"
              ? {}
              : {
                  form: {
                    _csrf: auth.csrf,
                    title: "Valid title",
                  },
                }),
          });

          assert.equal(response.status, 404, `${method} ${id}`);
        }
      }

      assert.equal(records.size, 0);
    },
  );

  it(
    "blocks missing, incorrect and another session's CSRF tokens before " +
      "any write",
    async () => {
      const auth = await authenticated();
      const other = await authenticated(userB);
      const id = String(seed()._id);
      for (const token of [undefined, "wrong-token", other.csrf]) {
        for (const [method, path] of [
          ["POST", "/project"],
          ["PUT", `/project/${id}`],
          ["DELETE", `/project/${id}`],
        ]) {
          const response = await request(path, {
            cookie: auth.cookie,
            method,
            form: {
              title: "Attempted change",
              ...(token === undefined ? {} : { _csrf: token }),
            },
          });

          assert.equal(response.status, 403, method);
        }
      }

      assert.equal(calls.length, 0);
      assert.equal(records.get(id).title, "Owner project");
    },
  );

  it("offers project deletion only inside the confirmation dialog", async () => {
    const auth = await authenticated();
    const projectPath = `/project/${seed()._id}`;
    const response = await request(projectPath, { cookie: auth.cookie });
    assert.equal(response.status, 200);

    const html = await response.text();
    const dialogPattern =
      /<dialog\b[^>]*id="projectDeleteDialog"[^>]*>[\s\S]*?<\/dialog>/;

    const dialog = html.match(dialogPattern)?.[0];
    assert.ok(dialog);

    const outside = html.replace(dialog, "");
    const trigger = outside.match(/<button\b[^>]*#projectDeleteDialog"[^>]*>/);
    assert.ok(trigger);
    assert.match(trigger[0], /type="button"/);
    assert.match(trigger[0], /data-bs-toggle="dialog"/);

    const action = `action="${projectPath}?_method=DELETE"`;
    const form = dialog.match(/<form\b[^>]*>[\s\S]*?<\/form>/)?.[0];
    assert.ok(form?.includes(action));
    assert.ok(!outside.includes(action));
    assert.match(form, /method="post"/);
    assert.ok(form.includes(`name="_csrf" value="${auth.csrf}"`));
    assert.match(form, /<button\b[^>]*type="submit"[^>]*>/);

    const cancel = dialog.match(/<button\b[^>]*>\s*취소\s*<\/button>/)?.[0];
    assert.ok(cancel);
    assert.match(cancel, /type="button"/);
    assert.match(cancel, /data-bs-dismiss="dialog"/);
  });

  it(
    "requires the form CSRF token when overriding the request method",
    async () => {
      const auth = await authenticated();
      const id = String(seed()._id);
      const projectPath = `/project/${id}`;
      const editAction = projectPath + "?_method=PUT";
      const deleteAction = projectPath + "?_method=DELETE";
      for (const [url, action] of [
        [projectPath + "/edit", editAction],
        [projectPath, deleteAction],
      ]) {
        const page = await request(url, { cookie: auth.cookie });
        assert.ok((await page.text()).includes(`action="${action}"`));
      }

      const updated = await request(editAction, {
        cookie: auth.cookie,
        method: "POST",
        form: {
          _csrf: auth.csrf,
          title: "Form update",
        },
      });

      assert.equal(updated.status, 303);
      assert.equal(records.get(id).title, "Form update");

      const headerOnly = await request(deleteAction, {
        cookie: auth.cookie,
        method: "POST",
        headers: { "x-csrf-token": auth.csrf },
      });

      assert.equal(headerOnly.status, 403);
      assert.ok(records.has(id));

      const deleted = await request(deleteAction, {
        cookie: auth.cookie,
        method: "POST",
        form: { _csrf: auth.csrf },
      });

      assert.equal(deleted.status, 303);
      assert.ok(!records.has(id));
    },
  );

  it(
    "validates required fields, types and length without creating or " +
      "changing data",
    async () => {
      const auth = await authenticated();
      const record = seed();
      for (const values of [
        {},
        { title: "  " },
        { title: ["array"] },
        { title: { value: "object" } },
        { title: "x".repeat(101) },
        {
          title: "Valid",
          description: "x".repeat(2001),
        },
        {
          title: "Valid",
          description: [],
        },
        {
          title: "Valid",
          git_repo: [],
        },
      ]) {
        const response = await request("/project", {
          cookie: auth.cookie,
          method: "POST",
          json: {
            _csrf: auth.csrf,
            totalWeeks: "1",
            weekPlan1: defaultPlan,
            ...values,
          },
        });

        assert.equal(response.status, 400);
      }

      const invalidUpdate = await request(`/project/${record._id}`, {
        cookie: auth.cookie,
        method: "PUT",
        form: {
          _csrf: auth.csrf,
          title: "",
        },
      });

      assert.equal(invalidUpdate.status, 400);
      assert.equal(records.size, 1);
      assert.equal(record.title, "Owner project");
    },
  );

  it(
    "accepts length boundaries and ignores ownership, timestamps and " +
      "extra body fields",
    async () => {
      const auth = await authenticated();
      const { id } = await create(auth, {
        title: "x".repeat(100),
        description: "y".repeat(2000),
        owner_id: userB,
        created_at: "1900-01-01",
        injected: "not-a-project-field",
      });

      const record = records.get(id);

      assert.equal(String(record.owner_id), userA);
      assert.ok(record.created_at instanceof Date);
      assert.equal(record.injected, undefined);

      const createdAt = record.created_at;
      const updated = await request(`/project/${id}`, {
        cookie: auth.cookie,
        method: "PUT",
        form: {
          _csrf: auth.csrf,
          title: "Still owned",
          owner_id: userB,
          created_at: "1900-01-01",
          injected: "bad",
        },
      });

      assert.equal(updated.status, 303);
      assert.equal(String(record.owner_id), userA);
      assert.equal(record.created_at, createdAt);
      assert.equal(record.injected, undefined);
    },
  );

  it("opens the linked GitHub repository for project members", async () => {
    const cookie = await login(userA);
    const otherCookie = await login(userB);
    const project = seed();
    const path = `/project/${project._id}`;
    const link = path + "/github";

    for (const page of ["/projects", path]) {
      const response = await request(page, { cookie });
      assert.equal(response.status, 200);
      assert.ok((await response.text()).includes(`href="${link}"`));
    }

    const outside = await request(link, { cookie: otherCookie });
    assert.equal(outside.status, 404);
    assert.equal(outside.headers.get("location"), null);

    project.members = [new mongoose.Types.ObjectId(userB)];
    for (const sessionCookie of [cookie, otherCookie]) {
      const response = await request(link, { cookie: sessionCookie });
      assert.equal(response.status, 302);
      assert.equal(
        response.headers.get("location"),
        "https://github.com/example/project",
      );
    }

    const invalid = ["", "owner/..", "https://github.com/owner/repo"];
    for (const repository of invalid) {
      project.git_repo = repository;
      const unlinked = await request(link, { cookie });
      assert.equal(unlinked.status, 404);
      assert.equal(unlinked.headers.get("location"), null);
    }
  });

  it(
    "rolls back a project deletion when removing its tasks fails",
    async () => {
      const auth = await authenticated();
      const { id } = await create(auth);
      failingMethod = "deleteTasks";
      const response = await request(`/project/${id}`, {
        cookie: auth.cookie,
        method: "DELETE",
        form: { _csrf: auth.csrf },
      });

      assert.equal(response.status, 500);
      assert.ok(records.has(id));
    },
  );

  it(
    "checks the project owner before returning repository commits",
    async () => {
      const project = seed(userA);
      const path = `/project/${project._id}/commits`;
      const other = await authenticated(userB);

      assert.equal((await request(path)).status, 302);
      assert.equal(
        (await request(path + "?branch=main", { cookie: other.cookie })).status,
        404,
      );

      const owner = await authenticated();

      assert.equal((await request(path, { cookie: owner.cookie })).status, 400);

      const result = await request(
        path + "?branch=main",
        { cookie: owner.cookie },
      );

      assert.equal(result.status, 200);
      assert.deepEqual(await result.json(), []);
    },
  );

  it(
    "links a project with no repository when its owner selects one",
    async () => {
      const auth = await authenticated();
      const project = seed();
      delete project.git_repo;
      project.git_repo_url = "https://github.com/example/project.git";
      const path = `/project/${project._id}`;
      const unlinked = await request(path + "/github", { cookie: auth.cookie });
      assert.equal(unlinked.status, 404);
      assert.equal(unlinked.headers.get("location"), null);

      const html = await (
        await request(path + "/edit", { cookie: auth.cookie })
      ).text();

      assert.doesNotMatch(html, /value="example\/project" selected/);
      assert.doesNotMatch(html, /name="git_repo_url"/);

      const response = await request(path, {
        cookie: auth.cookie,
        method: "PUT",
        form: {
          _csrf: auth.csrf,
          title: project.title,
          git_repo: "team/selected",
        },
      });

      assert.equal(response.status, 303);
      assert.equal(project.git_repo, "team/selected");
      const linked = await request(path + "/github", { cookie: auth.cookie });
      assert.equal(linked.status, 302);
      assert.equal(
        linked.headers.get("location"),
        "https://github.com/team/selected",
      );
    },
  );

  it("validates repository selections", async () => {
    const auth = await authenticated();
    for (const repo of [
      "owner/..",
      "owner/repo/extra",
      "https://example.test/repo",
      { name: "test" },
    ]) {
      const response = await request("/project", {
        cookie: auth.cookie,
        method: "POST",
        json: {
          _csrf: auth.csrf,
          title: "GitHub",
          git_repo: repo,
          totalWeeks: "1",
          weekPlan1: defaultPlan,
        },
      });

      assert.equal(response.status, 400);
    }

    const { id } = await create(auth, { git_repo: "octocat/hello-world" });

    assert.equal(records.get(id).git_repo, "octocat/hello-world");
  });

  it(
    "uses only the selected repository for linking and unlinking",
    async () => {
      const auth = await authenticated();
      const response = await request("/project", { cookie: auth.cookie });
      const html = await response.text();

      assert.match(html, /<select[^>]*name="git_repo"/);
      assert.doesNotMatch(html, /name="git_repo_url"/);

      const oldUrl = "https://github.com/team/manual.git";
      const unlinked = await create(auth, { git_repo_url: oldUrl });

      assert.equal(records.get(unlinked.id).git_repo, "");
      assert.equal(records.get(unlinked.id).git_repo_url, undefined);

      const { id } = await create(auth, {
        git_repo: "team/selected",
        git_repo_url: oldUrl,
      });

      assert.equal(records.get(id).git_repo, "team/selected");

      const update = (values) =>
        request(`/project/${id}`, {
          cookie: auth.cookie,
          method: "PUT",
          form: {
            _csrf: auth.csrf,
            title: "Updated",
            ...values,
          },
        });

      assert.equal((await update({ git_repo_url: oldUrl })).status, 303);
      assert.equal(records.get(id).git_repo, "team/selected");
      assert.equal((await update({ git_repo: "team/listed" })).status, 303);
      assert.equal(records.get(id).git_repo, "team/listed");
      assert.equal((await update({ git_repo: "" })).status, 303);
      assert.equal(records.get(id).git_repo, "");
    },
  );

  it(
    "escapes stored project text and keeps database failure details out " +
      "of HTML",
    async () => {
      const auth = await authenticated();
      const payload = '<img src=x onerror="alert(1)">';
      const { id } = await create(auth, {
        title: payload,
        description: '<script>alert("unsafe")</script>',
      });

      for (const path of [
        "/projects",
        `/project/${id}`,
        `/project/${id}/edit`,
      ]) {
        const response = await request(path, { cookie: auth.cookie });
        const html = await response.text();

        assert.equal(response.status, 200);
        assert.ok(!html.includes(payload), path);
        assert.ok(!html.includes('<script>alert("unsafe")</script>'), path);
        assert.ok(html.includes("&lt;img"), path);
      }

      for (const [method, path, failed] of [
        ["GET", "/projects", "find"],
        ["GET", `/project/${id}`, "findOne"],
        ["POST", "/project", "create"],
        ["PUT", `/project/${id}`, "findOneAndUpdate"],
        ["DELETE", `/project/${id}`, "findOneAndDelete"],
      ]) {
        failingMethod = failed;
        const form = {
          _csrf: auth.csrf,
          title: "Valid title",
          totalWeeks: "1",
          weekPlan1: defaultPlan,
        };

        const response = await request(path, {
          cookie: auth.cookie,
          method,
          form: method === "GET" ? undefined : form,
        });

        assert.equal(response.status, 500, failed);
        assert.ok(
          !(await response.text()).includes(
            "synthetic-private-database-detail",
          ),
        );
      }
    },
  );

  describe("Project week plans", () => {
    const createdAtMs = Date.parse("2026-12-09T08:37:45.678+09:00");
    const firstDeadlineMs = Date.parse("2026-12-16T00:00:00+09:00");

    it("sets first-week task deadlines at Korean midnight", async (t) => {
    it("sets first-week task deadlines at Korean midnight", async (t) => {
      t.mock.timers.enable({
        apis: ["Date"],
        now: createdAtMs,
      });

      const auth = await authenticated();
      const titles = ["First screen", "Add routes"];
      const { id } = await create(
        auth,
        { weekPlan1: ["  First screen  ", "Add routes"] },
      );

      const project = records.get(id);

      assert.equal(project.created_at.getTime(), createdAtMs);
      assert.equal(project.total_weeks, 1);
      assert.ok(!Object.hasOwn(project, "scrum_week"));

      const tasks = plannedTasks(id, 1);

      assert.deepEqual(
        tasks.map((task) => task.title),
        titles,
      );

      assert.ok(
        tasks.every((task) => task.deadline.getTime() === firstDeadlineMs),
      );

      assert.ok(tasks.every((task) => task.is_done === false));

      const page = await request(`/project/${id}`, { cookie: auth.cookie });

      assert.equal(page.status, 200);

      const html = await page.text();
      for (const title of titles) assert.ok(html.includes(title));
    });

    it("preserves legacy weekly records when viewing the project", async () => {
      const auth = await authenticated();
      const project = seed();
      project.scrum_week = 2;
      const oldReport = {
        project_id: project._id,
        report: "Old form",
      };

      legacyReports.set("old", oldReport);

      const page = await request(
        `/project/${project._id}`,
        { cookie: auth.cookie },
      );

      assert.equal(page.status, 200);
      assert.ok(!(await page.text()).includes("Old form"));
      assert.equal(project.scrum_week, 2);
      assert.deepEqual(legacyReports.get("old"), oldReport);
      assert.equal(taskRows.size, 0);
    });

    it("uses the Korean creation date across midnight", async (t) => {
    it("uses the Korean creation date across midnight", async (t) => {
      const midnight = Date.parse("2027-01-01T00:00:00+09:00");
      t.mock.timers.enable({
        apis: ["Date"],
        now: midnight - 1,
      });

      const auth = await authenticated();
      const before = await create(auth);
      t.mock.timers.setTime(midnight);
      const after = await create(auth);

      assert.equal(
        plannedTasks(before.id, 1)[0].deadline.getTime(),
        Date.parse("2027-01-07T00:00:00+09:00"),
      );

      assert.equal(
        plannedTasks(after.id, 1)[0].deadline.getTime(),
        Date.parse("2027-01-08T00:00:00+09:00"),
      );
    });

    it("requires an explicit project duration between 1 and 52", async () => {
      const auth = await authenticated();
      const invalidCounts = [
        undefined,
        "",
        " ",
        "0",
        "-1",
        "1.5",
        "many",
        "53",
        ["1", "2"],
      ];

      for (const count of invalidCounts) {
        const response = await request("/project", {
          method: "POST",
          cookie: auth.cookie,
          json: {
            _csrf: auth.csrf,
            title: "Duration validation",
            totalWeeks: count,
            weekPlan1: defaultPlan,
          },
        });

        assert.equal(response.status, 400, String(count));
      }

      assert.equal(records.size, 0);
      assert.equal(taskRows.size, 0);
    });

    it("requires a nonempty plan for each selected week", async () => {
      const auth = await authenticated();
      const invalidPlans = [
        {},
        { weekPlan2: [" ", ""] },
        { weekPlan2: "x".repeat(101) },
        { weekPlan2: Array(21).fill("Task") },
        {
          weekPlan2: "Build",
          weekPlan4: "Outside the project",
        },
      ];

      for (const fields of invalidPlans) {
        const response = await request("/project", {
          method: "POST",
          cookie: auth.cookie,
          form: {
            _csrf: auth.csrf,
            title: "Keep my project",
            totalWeeks: "3",
            weekPlan1: "Sketch",
            weekPlan3: "Publish",
            ...fields,
          },
        });

        assert.equal(response.status, 400);

        const html = await response.text();
        for (const value of ["Keep my project", "Sketch", "Publish"]) {
          assert.ok(html.includes('value="' + value + '"'));
        }

        assert.ok(html.includes('name="weekPlan2"'));
      }

      assert.equal(records.size, 0);
      assert.equal(taskRows.size, 0);
    });

    it(
      "resizes the plan without JavaScript before a project is saved",
      async () => {
        const auth = await authenticated();
        const response = await request("/project", {
          method: "POST",
          cookie: auth.cookie,
          form: {
            _csrf: auth.csrf,
            title: "",
            prepareWeeks: "1",
            totalWeeks: "3",
            weekPlan1: ["Already entered", "Keep this too"],
          },
        });

        assert.equal(response.status, 200);

        const html = await response.text();
        for (const value of ["Already entered", "Keep this too"]) {
          assert.ok(html.includes('value="' + value + '"'));
        }

        for (const week of [1, 2, 3]) {
          assert.ok(html.includes('name="weekPlan' + week + '"'));
        }

        assert.ok(!html.includes('name="weekPlan4"'));
        assert.equal(records.size, 0);
        assert.equal(taskRows.size, 0);
      },
    );

    it(
      "accepts full-year maximum task plans and ten maximum-size typed " +
        "fields in one form",
      async () => {
        const auth = await authenticated();
        const fields = Array.from({ length: 10 }, (_, index) => ({
          label: String(index) + "항".repeat(39),
          type: "string",
          value: "나".repeat(300),
        }));

        const plans = {
          totalWeeks: "52",
          title: "가".repeat(100),
          description: "다".repeat(2000),
          custom_fields_present: "1",
          custom_label: fields.map((field) => field.label),
          custom_type: fields.map((field) => field.type),
          custom_value: fields.map((field) => field.value),
        };

        for (let week = 1; week <= 52; week++) {
          plans["weekPlan" + week] = Array.from({ length: 20 }, (_, index) =>
            (week + "-" + index).padEnd(100, "가"),
          );
        }

        const { id } = await create(auth, plans);

        assert.equal(records.get(id).total_weeks, 52);
        assert.deepEqual(
          records.get(id).custom_fields,
          Object.fromEntries(fields.map(({ label, value }) => [label, value])),
        );
        assert.equal(records.get(id).description.length, 2000);
        assert.equal(taskRows.size, 1040);

        const firstDeadline = plannedTasks(id, 1)[0].deadline.getTime();
        for (let week = 1; week <= 52; week++) {
          const expected = plans["weekPlan" + week];
          const tasks = plannedTasks(id, week);

          assert.deepEqual(
            tasks.map((task) => task.title),
            expected,
          );

          const due = firstDeadline + (week - 1) * weekMs;

          assert.ok(tasks.every((task) => task.deadline.getTime() === due));
        }
      },
    );

    it("requires a valid first plan before persisting anything", async () => {
      const auth = await authenticated();
      const invalidPlans = [
        undefined,
        "  ",
        "x".repeat(101),
        [],
        ["", "  "],
        ["Keep task", 1],
        ["Keep task", { title: "Nested" }],
        ["Two\nlines", "Task"],
        ["Keep task", "x".repeat(101)],
        Array(21).fill("Task"),
        undefined,
        "  ",
        "x".repeat(101),
        [],
        ["", "  "],
        ["Keep task", 1],
        ["Keep task", { title: "Nested" }],
        ["Two\nlines", "Task"],
        ["Keep task", "x".repeat(101)],
        Array(21).fill("Task"),
        Array(21).fill("Task").join("\n"),
      ];

      for (const weekPlan1 of invalidPlans) {
        const response = await request("/project", {
          cookie: auth.cookie,
          method: "POST",
          json: {
            _csrf: auth.csrf,
            title: "Keep title",
            totalWeeks: "1",
            weekPlan1,
          },
        });

        assert.equal(response.status, 400);

        const html = await response.text();

        assert.ok(html.includes("Keep title"));

        if (weekPlan1?.includes("Keep task")) {
          assert.ok(html.includes('value="Keep task"'));
        }
      }

      assert.equal(records.size, 0);
      assert.equal(taskRows.size, 0);
    });

    it("creates tasks in order from repeated title fields", async () => {
      const auth = await authenticated();
      const titles = Array.from({ length: 20 }, (_, index) => "작업 " + index);
      titles[0] = "가".repeat(100);
      const { id } = await create(auth, {
        totalWeeks: "2",
        weekPlan1: ["", ...titles, "   "],
        weekPlan2: ["  Next task  ", "  ", "Discuss, review"],
      });

      assert.deepEqual(
        plannedTasks(id, 1).map((task) => task.title),
        titles,
      );
      assert.deepEqual(
        plannedTasks(id, 1).map((task) => task.title),
        titles,
      );

      assert.equal(records.get(id).total_weeks, 2);

      const nextTitles = ["Next task", "Discuss, review"];

      assert.deepEqual(
        plannedTasks(id, 2).map((task) => task.title),
        nextTitles,
      );
    });

    it("restores individual titles after another field fails", async () => {
      const auth = await authenticated();
      const titles = ["Keep first", "Keep second"];
      const project = await request("/project", {
        cookie: auth.cookie,
        method: "POST",
        form: {
          _csrf: auth.csrf,
          title: "",
          totalWeeks: "2",
          weekPlan1: titles[0],
          weekPlan2: titles[1],
        },
      });

      assert.equal(project.status, 400);

      const html = await project.text();
      for (const title of titles) {
        assert.ok(html.includes('value="' + title + '"'));
      }

      assert.equal(records.size, 0);
      assert.equal(taskRows.size, 0);
    });

    it("rolls back creation if writing the second week fails", async () => {
      const auth = await authenticated();
      failingMethod = "secondWeekTask";
      const failed = await request("/project", {
        cookie: auth.cookie,
        method: "POST",
        form: {
          _csrf: auth.csrf,
          title: "Rollback",
          totalWeeks: "2",
          weekPlan1: defaultPlan,
          weekPlan2: "Second week",
        },
      });

      assert.equal(failed.status, 500);
      assert.equal(records.size, 0);
      assert.equal(taskRows.size, 0);
    });

    it("rolls back deletion if cleaning up legacy reports fails", async () => {
      const auth = await authenticated();
      const { id } = await create(auth);
      legacyReports.set("old", { project_id: records.get(id)._id });
      failingMethod = "deleteLegacyReports";
      const removed = await request(`/project/${id}`, {
        cookie: auth.cookie,
        method: "DELETE",
        form: { _csrf: auth.csrf },
      });

      assert.equal(removed.status, 500);
      assert.ok(records.has(id));
      assert.equal(legacyReports.size, 1);
      assert.equal(taskRows.size, 1);
    });
  });
});
