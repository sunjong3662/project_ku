import express from "express";
import { maxProjectWeeks } from "../models/project_model.js";
import { projectFieldLimits } from "../module/project_fields.js";
import { projectFieldLimits } from "../module/project_fields.js";

export const parseProjectCreationForm: express.RequestHandler[] = [
  express.urlencoded({
    extended: false,
    limit: "1mb",
    parameterLimit: maxProjectWeeks * 20 + projectFieldLimits.count * 3 + 20,
    parameterLimit: maxProjectWeeks * 20 + projectFieldLimits.count * 3 + 20,
  }),
  express.json({ limit: "1mb" }),
];
