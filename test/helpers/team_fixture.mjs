import express from "express";
import session from "express-session";
import methodOverride from "method-override";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import { authRouter } from "../../dist/routers/auth_router.js";
import { projectRouter } from "../../dist/routers/project_router.js";
import taskRouter from "../../dist/routers/task_router.js";
import User from "../../dist/models/user_model.js";
import Project from "../../dist/models/project_model.js";
import Task from "../../dist/models/task_model.js";
import {
  parseProjectCreationForm,
} from "../../dist/middlewares/project_form_parser.js";

export const ownerId = "507f1f77bcf86cd799439011";
export const memberId = "507f1f77bcf86cd799439012";
export const outsiderId = "507f1f77bcf86cd799439013";
export const projectId = "507f1f77bcf86cd799439021";

export function attachCompletionEvidence(task) {
  task.photo = {
    contentType: "image/gif",
    data: Buffer.from(
      "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
      "base64",
    ),
  };

  task.attachment = {
    filename: "completion-proof.txt",
    data: Buffer.from("Completed task evidence"),
  };
}

function copy(value) {
  if (value instanceof mongoose.Types.ObjectId)
    return new mongoose.Types.ObjectId(String(value));

  if (value instanceof Date) return new Date(value);
  if (Buffer.isBuffer(value)) return Buffer.from(value);
  if (value instanceof Map) return copy(Object.fromEntries(value));
  if (Array.isArray(value)) return value.map(copy);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, copy(item)]),
    );

  return value;
}

const equal = (a, b) => (a == null && b == null) || String(a) === String(b);
const fieldValue = (record, key) =>
  key.split(".").reduce((value, part) => value?.[part], record);

function matches(record, filter) {
  return Object.entries(filter).every(([key, expected]) => {
    if (key === "$or") return expected.some((part) => matches(record, part));
    const actual = fieldValue(record, key);
    if (
      expected &&
      typeof expected === "object" &&
      !(expected instanceof mongoose.Types.ObjectId) &&
      !(expected instanceof Date)
    ) {
      return Object.entries(expected).every(([op, value]) => {
        if (op === "$in")
          return value.some((item) =>
            Array.isArray(actual)
              ? actual.some((entry) => equal(entry, item))
              : equal(actual, item),
          );

        if (op === "$ne")
          return Array.isArray(actual)
            ? !actual.some((item) => equal(item, value))
            : !equal(actual, value);

        if (op === "$exists") return (actual !== undefined) === value;
        if (op === "$gt") return actual > value;
        if (op === "$gte") return actual >= value;
        if (op === "$lt") return actual < value;
        throw new Error("Unsupported test query operator: " + op);
      });
    }

    return Array.isArray(actual)
      ? actual.some((item) => equal(item, expected))
      : equal(actual, expected);
  });
}

function apply(record, update) {
  Object.assign(record, copy(update.$set || {}));
  for (const key of Object.keys(update.$unset || {})) delete record[key];
  for (const [key, amount] of Object.entries(update.$inc || {}))
    record[key] = (record[key] || 0) + amount;

  for (const [key, value] of Object.entries(update.$addToSet || {})) {
    record[key] ||= [];
    if (!record[key].some((item) => equal(item, value)))
      record[key].push(copy(value));
  }

  for (const [key, value] of Object.entries(update.$pull || {}))
    record[key] = (record[key] || []).filter((item) => !equal(item, value));
}

export async function startTeamFixture({ port = 0 } = {}) {
  const state = {
    users: new Map(),
    projects: new Map(),
    tasks: new Map(),
    legacyScrums: new Map(),
    legacyReports: new Map(),
    writes: [],
    beforeLock: null,
    failLegacyDelete: false,
  };

  const restores = [];
  function mock(object, name, fn) {
    const original = object[name];
    restores.push(() => {
      object[name] = original;
    });

    object[name] = fn;
  }

  for (const [id, name, discord] of [
    [ownerId, "테스트 소유자", "111111111111111111"],
    [memberId, "테스트 참여자", "222222222222222222"],
    [outsiderId, "테스트 외부인", "333333333333333333"],
  ]) {
    state.users.set(
      id,
      new User({
        _id: id,
        name,
        discord_id: discord,
      }).toObject(),
    );
  }

  state.projects.set(projectId, {
    ...new Project({
      _id: projectId,
      owner_id: ownerId,
      title: "팀 협업 확인",
      description: "팀 초대와 작업을 확인하는 분리된 테스트 프로젝트입니다.",
      git_repo: "",
    }).toObject({ flattenMaps: true }),
    __v: 0,
    created_at: new Date(),
    updated_at: new Date(),
  });

  for (const [model, map] of [
    [User, state.users],
    [Project, state.projects],
    [Task, state.tasks],
  ]) {
    const getRows = (filter) =>
      [...map.values()].filter((record) => matches(record, filter));

    function query(get) {
      let order = null,
        selection = "";

      const run = () => {
        let value = copy(get());
        if (Array.isArray(value) && order)
          value.sort((a, b) => {
            for (const [key, direction] of Object.entries(order)) {
              if (a[key] < b[key]) return -direction;
              if (a[key] > b[key]) return direction;
            }

            return 0;
          });

        if (model === Project && !selection.includes("+invite_hash")) {
          for (const row of Array.isArray(value) ? value : [value]) {
            if (row) {
              delete row.invite_hash;
              delete row.invite_expires_at;
            }
          }
        }

        return value;
      };

      const result = {
        select(value) {
          selection = value;
          return result;
        },
        sort(value) {
          order = value;
          return result;
        },
        session() {
          return result;
        },
        lean: async () => run(),
        then(resolve, reject) {
          return Promise.resolve().then(run).then(resolve, reject);
        },
      };

      return result;
    }

    mock(model, "find", (filter) => query(() => getRows(filter)));
    mock(model, "findOne", (filter) => query(() => getRows(filter)[0] || null));
    mock(model, "findById", (id) => query(() => map.get(String(id)) || null));
    mock(model, "exists", (filter) =>
      query(() => {
        const row = getRows(filter)[0];
        return row ? { _id: row._id } : null;
      }),
    );

    mock(model, "create", async (values, options) => {
      const items = Array.isArray(values) ? values : [values];
      const created = [];
      for (const value of items) {
        const document = new model(value);
        await document.validate();
        const row = {
          ...document.toObject({ flattenMaps: true }),
          __v: 0,
        };

        if (model === Project)
          Object.assign(row, {
            created_at: new Date(),
            updated_at: new Date(),
          });

        if (model === Task)
          Object.assign(row, {
            createdAt: new Date(),
            updatedAt: new Date(),
          });

        map.set(String(row._id), row);
        created.push(copy(row));
        state.writes.push({
          model: model.modelName,
          action: "create",
          id: String(row._id),
        });
      }

      return Array.isArray(values) ? created : created[0];
    });

    mock(model, "insertMany", async (values, options) =>
      model.create(values, options),
    );

    mock(model, "findOneAndUpdate", async (filter, update, options = {}) => {
      if (
        model === Project &&
        Object.keys(update).length === 1 &&
        update.$inc?.__v &&
        state.beforeLock
      ) {
        const beforeLock = state.beforeLock;
        state.beforeLock = null;
        beforeLock();
      }

      const row = getRows(filter)[0];
      if (!row) return null;
      const before = copy(row);
      if (options.runValidators) {
        const paths = Object.keys({ ...update.$set, ...update.$unset });
        await model.validate(update.$set ?? {}, paths);
      }

      apply(row, update);
      state.writes.push({
        model: model.modelName,
        action: "update",
        id: String(row._id),
      });

      return copy(
        options.new || options.returnDocument === "after" ? row : before,
      );
    });

    mock(model, "findOneAndDelete", async (filter) => {
      const row = getRows(filter)[0];
      if (!row) return null;
      map.delete(String(row._id));
      state.writes.push({
        model: model.modelName,
        action: "delete",
        id: String(row._id),
      });

      return copy(row);
    });

    mock(model, "updateMany", async (filter, update) => {
      const rows = getRows(filter);
      rows.forEach((row) => apply(row, update));
      return { modifiedCount: rows.length };
    });

    mock(model, "deleteMany", async (filter) => {
      const rows = getRows(filter);
      rows.forEach((row) => map.delete(String(row._id)));
      return { deletedCount: rows.length };
    });
  }

  for (const [collection, rows] of [
    ["scrums", state.legacyScrums],
    ["scrumweeks", state.legacyReports],
  ]) {
    mock(Project.db.collection(collection), "deleteMany", async (filter) => {
      if (state.failLegacyDelete) throw new Error("legacy cleanup failed");
      const selected = [...rows].filter(([, row]) => matches(row, filter));
      for (const [key] of selected) rows.delete(key);
      return { deletedCount: selected.length };
    });
  }

  let transactionQueue = Promise.resolve();
  mock(Project.db, "transaction", (callback) => {
    const result = transactionQueue.then(async () => {
      const maps = [
        state.projects,
        state.tasks,
        state.legacyScrums,
        state.legacyReports,
      ];

      const before = maps.map((map) =>
        [...map.entries()].map(([id, row]) => [id, copy(row)]),
      );

      try {
        return await callback({ fixture: true });
      } catch (error) {
        maps.forEach((map, i) => {
          map.clear();
          before[i].forEach(([id, row]) => map.set(id, row));
        });

        throw error;
      }
    });

    transactionQueue = result.catch(() => {});
    return result;
  });

  const app = express();
  app.set("view engine", "ejs");
  app.set("views", fileURLToPath(new URL("../../views", import.meta.url)));
  app.use(
    "/vendor/bootstrap",
    express.static(
      fileURLToPath(
        new URL("../../node_modules/bootstrap/dist", import.meta.url),
      ),
    ),
  );

  for (const dir of ["css", "js", "images", "vendor"])
    app.use(
      "/" + dir,
      express.static(
        fileURLToPath(new URL("../../public/" + dir, import.meta.url)),
      ),
    );

  app.post("/project", parseProjectCreationForm);
  app.use(
    express.urlencoded({
      extended: false,
      limit: "64kb",
    }),
  );

  app.use(express.json({ limit: "64kb" }));
  app.use(methodOverride("_method"));
  app.use((req, res, next) => {
    res.locals.currentUser = null;
    res.locals.csrfToken = "";
    next();
  });

  app.use(
    session({
      name: "ku.team.fixture.sid",
      secret: "isolated-team-fixture-only",
      resave: false,
      saveUninitialized: false,
    }),
  );

  app.get("/__test/login/:userId", (req, res, next) => {
    if (!state.users.has(req.params.userId)) return res.sendStatus(404);
    req.session.regenerate((error) => {
      if (error) return next(error);
      req.session.userId = req.params.userId;
      req.session.csrfToken = randomBytes(32).toString("hex");
      return res.redirect("/projects");
    });
  });

  app.use(authRouter);
  app.use(taskRouter);
  app.use(projectRouter);
  app.use((req, res) => res.sendStatus(404));
  app.use((error, req, res, next) =>
    res.status(error.status || 500).render("error", {
      title: "Test error",
      statusCode: error.status || 500,
      message: "Request failed",
    }),
  );

  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(port, "127.0.0.1", () => resolve(listener));
    listener.once("error", reject);
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  async function request(path, { cookie, form, json, ...options } = {}) {
    const headers = {
      ...options.headers,
      ...(cookie ? { cookie } : {}),
    };

    let body;
    if (form) {
      body = new URLSearchParams(form);
      headers["content-type"] = "application/x-www-form-urlencoded";
    }

    if (json) {
      body = JSON.stringify(json);
      headers["content-type"] = "application/json";
    }

    return fetch(baseUrl + path, {
      ...options,
      headers,
      body,
      redirect: "manual",
    });
  }

  async function login(id) {
    const response = await request("/__test/login/" + id);
    const cookie = response.headers.getSetCookie()[0].split(";", 1)[0];
    const html = await (await request("/projects", { cookie })).text();
    return {
      cookie,
      csrf: html.match(/name="_csrf" value="([a-f0-9]+)"/)[1],
    };
  }

  return {
    state,
    baseUrl,
    request,
    login,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      restores.reverse().forEach((restore) => restore());
    },
  };
}
