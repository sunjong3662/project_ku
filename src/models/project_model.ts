import mongoose from "mongoose";
import { isGitHubRepository } from "../module/github_module.js";

type ProjectData = {
  owner_id: mongoose.Types.ObjectId;
  members: mongoose.Types.ObjectId[];
  invite_hash?: string;
  invite_expires_at?: Date;
  title: string;
  description: string;
  git_repo?: string;
  git_repo_url?: string;
  created_at: Date;
  updated_at: Date;
};

// 이전 버전의 HTTPS 주소도 새 폼의 owner/repo 값으로 읽는다.
export function repositoryFromUrl(value: string) {
  const path = /^https:\/\/github\.com\/([^/?#]+\/[^/?#]+)\/?$/i.exec(value)?.[1];
  const name = path?.replace(/\.git$/i, "");
  return isGitHubRepository(name) ? name : "";
}

export function projectRepository(project: Pick<ProjectData, "git_repo" | "git_repo_url">) {
  if (project.git_repo !== undefined) {
    return isGitHubRepository(project.git_repo) ? project.git_repo : "";
  }
  return repositoryFromUrl(project.git_repo_url ?? "");
}

const projectSchema = new mongoose.Schema<ProjectData>({
  owner_id: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  members: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
  invite_hash: { type: String, select: false },
  invite_expires_at: { type: Date, select: false },
  title: { type: String, required: true, trim: true, maxlength: 100 },
  description: { type: String, trim: true, maxlength: 2000, default: "" },
  git_repo: {
    type: String,
    trim: true,
    validate: (name: string) => name === "" || isGitHubRepository(name),
  },
  git_repo_url: String,
}, {
  timestamps: { createdAt: "created_at", updatedAt: "updated_at" },
});

projectSchema.index({ owner_id: 1, created_at: -1 });
projectSchema.index({ members: 1, created_at: -1 });
projectSchema.index({ invite_hash: 1 }, { sparse: true });
export default mongoose.model("Project", projectSchema);
