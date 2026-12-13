import "dotenv/config";

import path from "node:path";
import express from "express";
import session from "express-session";
import methodOverride from "method-override";
import MongoStore from "connect-mongo";
import { fileURLToPath } from "node:url";

import { connectDB } from "./config/db.js";
import { handleError, handleNotFound } from "./middlewares/error_middleware.js";
import { parseProjectCreationForm } from "./middlewares/project_form_parser.js";

import Task from "./models/task_model.js";
import User from "./models/user_model.js";
import Project from "./models/project_model.js";

import taskRouter from "./routers/task_router.js";
import { authRouter } from "./routers/auth_router.js";
import { projectRouter } from "./routers/project_router.js";

const app = express();
const port = Number(process.env.PORT ?? 3000);
const rootPath = fileURLToPath(new URL("../", import.meta.url));

app.set("view engine", "ejs");
app.set("views", path.join(rootPath, "views"));
app.use(
  "/vendor/bootstrap",
  express.static(path.join(rootPath, "node_modules/bootstrap/dist")),
);

for (const dir of ["css", "images", "js", "vendor"]) {
  app.use(`/${dir}`, express.static(path.join(rootPath, "public", dir)));
}

if (process.env.TRUST_PROXY) {
  app.set("trust proxy", process.env.TRUST_PROXY);
}

app.use((req, res, next) => {
  res.locals.currentUser = null;
  res.locals.csrfToken = "";
  res.set("Cache-Control", "no-store");
  next();
});
app.post("/project", parseProjectCreationForm);
app.use(express.urlencoded({ extended: false, limit: "64kb" }));
app.use(express.json({ limit: "64kb" }));
app.use(methodOverride("_method"));

(async () => {
  const sessionSecret = process.env.SESSION_SECRET;
  if (!sessionSecret) {
    throw new Error("Please set SESSION_SECRET in your .env file!");
  }

  const db = await connectDB();
  await User.init();
  await Project.init();
  await Task.init();
  await Scrum.init();

  app.use(
    session({
      name: process.env.SESSION_COOKIE_NAME || "projectku.sid",
      secret: sessionSecret,
      resave: false,
      saveUninitialized: false,
      store: MongoStore.create({
        client: db.connection.getClient(),
        dbName: db.connection.name,
        collectionName: "sessions",
      }),
      cookie: {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        maxAge: 24 * 60 * 60 * 1000,
      },
    }),
  );

  app.get("/", (req, res) =>
    res.redirect(req.session.userId ? "/projects" : "/login"),
  );

  app.use(authRouter);
  app.use(taskRouter);
  app.use(projectRouter);

  app.use(handleNotFound);
  app.use(handleError);

  app.listen(port, () => {
    console.log(`Listening on ${port}`);
  });
})().catch((err) => {
  console.error("Failed to start server:", err);
  process.exitCode = 1;
});
