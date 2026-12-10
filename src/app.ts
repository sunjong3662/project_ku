import express from "express";
import type { Request, Response, NextFunction } from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import session from "express-session";
import { GitHubApiError } from "./module/github_module.js";
import MongoStore from "connect-mongo";
import { connectDB } from "./config/db.js";
import { parseProjectCreationForm } from "./middlewares/project_form_parser.js";
import { authRouter } from "./routers/auth_router.js";
import User from "./models/user_model.js";
import Project from "./models/project_model.js";
import { projectRouter } from "./routers/project_router.js";
import taskRouter from "./routers/task_router.js";
import "dotenv/config";
import Task from "./models/task_model.js";
import Scrum from "./models/scrum_model.js";

const app = express();
const PORT = Number(process.env.PORT ?? 3000);
const rootPath = fileURLToPath(new URL("../", import.meta.url));

app.set("view engine", "ejs");
app.set("views", path.join(rootPath, "views"));
app.use("/vendor/bootstrap", express.static(path.join(rootPath, "node_modules/bootstrap/dist")));
// 스크린샷과 첨부 파일은 프로젝트 참여 상태를 확인하는 라우트에서 제공한다.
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

  // 로그인 세션도 현재 연결한 DB에 저장합니다.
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

  app.get("/", (req, res) => res.redirect(req.session.userId ? "/projects" : "/login"));
  app.get("/login", (req, res) => {
    if (req.session.userId) {
      return res.redirect("/projects");
    }
    res.render("login", { title: "로그인" });
  });

  app.use(authRouter);
  app.use(taskRouter);
  app.use(projectRouter);

  app.use((req, res) =>
    res.status(404).render("error", {
      title: "페이지를 찾을 수 없습니다",
      statusCode: 404,
      message: "요청한 페이지가 없습니다.",
    }),
  );

  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      return next(err);
    }
    if (err instanceof GitHubApiError) {
      return res.status(err.status).render("error", {
        title: "GitHub 요청 실패",
        statusCode: err.status,
        message: err.message,
      });
    }
    let statusCode = 500;
    if (
      typeof err === "object" &&
      err !== null &&
      "status" in err &&
      (err.status === 400 || err.status === 413 || err.status === 502)
    ) {
      statusCode = err.status;
    }
    res.status(statusCode).render("error", {
      title: statusCode >= 500 ? "오류가 발생했습니다" : "입력 내용을 확인해주세요",
      statusCode,
      message:
        statusCode === 413
          ? "입력 내용을 줄여서 다시 시도해주세요."
          : statusCode === 400
            ? "입력 형식이 올바르지 않습니다. 화면을 새로 열고 다시 시도해주세요."
            : "요청을 처리하지 못했습니다. 잠시 후 다시 시도해주세요.",
    });
  });

  app.listen(PORT, () => {
    console.log(`Listening on ${PORT}`);
  });
})().catch((err) => {
  console.error("Failed to start server:", err);
  process.exitCode = 1;
});
