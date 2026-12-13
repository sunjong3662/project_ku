import type { ErrorRequestHandler, RequestHandler } from "express";
import { GitHubApiError } from "../module/github_module.js";

export const handleNotFound: RequestHandler = (_req, res) => {
  res.status(404).render("error", {
    title: "페이지를 찾을 수 없습니다",
    statusCode: 404,
    message: "요청한 페이지가 없습니다.",
  });
};

export const handleError: ErrorRequestHandler = (
  err: unknown,
  _req,
  res,
  next,
) => {
  if (res.headersSent) return next(err);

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
    title:
      statusCode >= 500 ? "오류가 발생했습니다" : "입력 내용을 확인해주세요",
    statusCode,
    message:
      statusCode === 413
        ? "입력 내용을 줄여서 다시 시도해주세요."
        : statusCode === 400
          ? "입력 형식이 올바르지 않습니다. 화면을 새로 열고 다시 시도해주세요."
          : "요청을 처리하지 못했습니다. 잠시 후 다시 시도해주세요.",
  });
};
