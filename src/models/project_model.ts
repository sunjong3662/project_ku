import mongoose from "mongoose";
import { isGitHubRepository } from "../module/github_module.js";
import {
  projectFieldLimits,
  projectFieldTypes,
  validProjectFieldValue,
} from "../module/project_fields.js";

import type { ProjectField } from "../module/project_fields.js";

export const maxProjectWeeks = 52;

type ProjectData = {
  owner_id: mongoose.Types.ObjectId;
  members: mongoose.Types.ObjectId[];
  invite_hash?: string;
  invite_expires_at?: Date;
  title: string;
  description: string;
  custom_fields: ProjectField[];
  git_repo?: string;
  total_weeks?: number;
  created_at: Date;
  updated_at: Date;
};

export function projectRepository(project: Pick<ProjectData, "git_repo">) {
  return isGitHubRepository(project.git_repo) ? project.git_repo : "";
}

const fieldSchema = new mongoose.Schema(
  {
    label: {
      type: String,
      required: true,
      trim: true,
      maxlength: projectFieldLimits.label,
    },
    type: {
      type: String,
      required: true,
      enum: Object.keys(projectFieldTypes),
    },
    value: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
    },
  },
  { _id: false },
);

const projectSchema = new mongoose.Schema<ProjectData>(
  {
    owner_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    members: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
      },
    ],
    invite_hash: {
      type: String,
      select: false,
    },
    invite_expires_at: {
      type: Date,
      select: false,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 2000,
      default: "",
    },
    custom_fields: {
      type: [fieldSchema],
      default: [],
      validate: {
        validator: (fields: ProjectField[]) =>
          fields.length <= projectFieldLimits.count &&
          new Set(
            fields.map((field) =>
              field.label?.trim().toLocaleLowerCase("ko-KR"),
            ),
          ).size === fields.length &&
          fields.every((field) =>
            validProjectFieldValue(field.type, field.value),
          ),
        message: "추가 필드의 이름·자료형·값을 확인해주세요.",
      },
    },
    git_repo: {
      type: String,
      trim: true,
      validate: (name: string) => name === "" || isGitHubRepository(name),
    },
    total_weeks: {
      type: Number,
      min: 1,
      max: maxProjectWeeks,
      validate: Number.isInteger,
    },
  },
  {
    timestamps: {
      createdAt: "created_at",
      updatedAt: "updated_at",
    },
  },
);

projectSchema.index({
  owner_id: 1,
  created_at: -1,
});

projectSchema.index({
  members: 1,
  created_at: -1,
});

projectSchema.index({ invite_hash: 1 }, { sparse: true });
export default mongoose.model("Project", projectSchema);
