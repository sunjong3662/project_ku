import express from "express";
import { maxProjectWeeks } from "../models/project_model.js";
import { projectFieldLimits } from "../module/project_fields.js";

// 52주 × 20개 한글 제목과 프로젝트 설명을 URL 인코딩해도 전송할 수 있다.
export const parseProjectCreationForm: express.RequestHandler[] = [
  express.urlencoded({
    extended: false,
    limit: "1mb",
    parameterLimit: maxProjectWeeks * 20 + projectFieldLimits.count * 3 + 20,
  }),
  express.json({ limit: "1mb" }),
];
