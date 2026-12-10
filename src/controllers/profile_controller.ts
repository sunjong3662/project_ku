import type { Request, Response } from "express";
import mongoose from "mongoose";
import User from "../models/user_model.js";
import Project, { projectRepository } from "../models/project_model.js";
import { publicProfile, readProfileForm } from "../module/profile_module.js";

const profileFields =
  "name discord_id avatar display_name bio interests website profile_theme profile_public featured_projects";

async function ownedProjects(userId: string) {
  return Project.find({ owner_id: userId })
    .select("title description git_repo git_repo_url")
    .sort({ updated_at: -1 })
    .lean();
}

async function renderProfile(
  req: Request,
  res: Response,
  values?: ReturnType<typeof readProfileForm>["values"],
  errors: Record<string, string> = {},
) {
  const user = res.locals.currentUser;
  const github = Boolean(req.session.githubAccessToken);
  const notice = req.query.saved === "1" ? "프로필을 저장했습니다." : "";
  const githubNotice = github && req.query.github === "1" ? "GitHub에 연동했습니다." : "";
  return res.status(Object.keys(errors).length ? 400 : 200).render("profile", {
    title: "내 프로필",
    github,
    hasRepoScope: req.session.githubHasRepoScope,
    notice,
    githubNotice,
    errors,
    projects: await ownedProjects(req.session.userId!),
    values: values || {
      display_name: user.display_name || "",
      bio: user.bio || "",
      interests: (user.interests || []).join(", "),
      website: user.website || "",
      profile_theme: user.profile_theme || "green",
      profile_public: user.profile_public === true,
      featured_projects: (user.featured_projects || []).map(String),
    },
    profile: publicProfile(user),
    publicPath: `/u/${user._id}`,
    isPublic: user.profile_public === true,
  });
}

export function showProfilePage(req: Request, res: Response) {
  return renderProfile(req, res);
}

export async function saveProfile(req: Request, res: Response) {
  const { values, fields, errors } = readProfileForm(req.body || {});
  const projects = await ownedProjects(req.session.userId!);
  const owned = new Set(projects.map((project) => String(project._id)));
  if (fields.featured_projects.some((id) => !owned.has(id))) {
    errors.featured_projects = "내 프로젝트만 대표 프로젝트로 선택할 수 있습니다.";
  }
  if (Object.keys(errors).length) return renderProfile(req, res, values, errors);
  const user = await User.findOneAndUpdate(
    { _id: req.session.userId! },
    { $set: fields },
    { runValidators: true, new: true },
  );
  if (!user) return profileNotFound(res);
  return res.redirect(303, "/profile?saved=1");
}

function profileNotFound(res: Response) {
  return res.status(404).render("error", {
    title: "프로필을 찾을 수 없습니다",
    statusCode: 404,
    message: "공개된 프로필이 없거나 비공개로 전환되었습니다.",
  });
}

async function renderPublicProfile(
  res: Response,
  user: {
    _id: mongoose.Types.ObjectId | string;
    name: string;
    discord_id?: string;
    avatar?: string | null;
    display_name?: string;
    bio?: string;
    interests?: string[];
    website?: string;
    profile_theme?: string;
    featured_projects?: mongoose.Types.ObjectId[];
  },
  preview: boolean,
) {
  const selected = (user.featured_projects || []).slice(0, 3);
  const projects = await Project.find({ owner_id: user._id, _id: { $in: selected } })
    .select("title description git_repo git_repo_url")
    .lean();
  const ordered = selected
    .map((id) => projects.find((project) => String(project._id) === String(id)))
    .filter((project) => project !== undefined);
  res.set("Cache-Control", "no-store");
  return res.render("profiles/public", {
    title: `${user.display_name || user.name}의 프로필`,
    profile: publicProfile(user),
    preview,
    projects: ordered.map((project) => ({
      title: project.title,
      description: project.description,
      git_repo: projectRepository(project),
    })),
  });
}

export async function showPublicProfile(req: Request, res: Response) {
  const id = req.params.id;
  if (typeof id !== "string" || !mongoose.isObjectIdOrHexString(id)) return profileNotFound(res);
  const user = await User.findOne({ _id: id, profile_public: true }).select(profileFields).lean();
  if (!user) return profileNotFound(res);
  return renderPublicProfile(res, user, false);
}

export function showProfilePreview(req: Request, res: Response) {
  return renderPublicProfile(res, res.locals.currentUser, true);
}
