import type { Request, Response } from "express";
import mongoose from "mongoose";
import User from "../models/user_model.js";
import { publicProfile, readProfileForm } from "../module/profile_module.js";

function renderProfile(
  req: Request,
  res: Response,
  values?: ReturnType<typeof readProfileForm>["values"],
  errors: Record<string, string> = {},
) {
  const user = res.locals.currentUser;
  const github = user.github_has_repo_scope != null;
  const notice = req.query.saved === "1" ? "프로필을 저장했습니다." : "";
  const githubNotice = 
    (github && req.query.github === "1") 
      ? "GitHub에 연동했습니다." 
      : "";

  return res.status(Object.keys(errors).length ? 400 : 200).render("profile", {
    title: "내 프로필",
    github,
    hasRepoScope: user.github_has_repo_scope,
    notice,
    githubNotice,
    errors,
    values: {
      display_name: user.display_name || "",
      bio: user.bio || "",
      email: user.email || "",
      ...values,
    },
    publicPath: `/profile/${user._id}`,
  });
}

/**
 * @route GET /profile
 * @description Show the profile editor.
 */
export function showProfilePage(req: Request, res: Response) {
  return renderProfile(req, res);
  return renderProfile(req, res);
}

/**
 * @route POST /profile
 * @description Save the user's public profile details.
 */
export async function saveProfile(req: Request, res: Response) {
  const { values, errors } = readProfileForm(req.body || {});

  if (Object.keys(errors).length)
    return renderProfile(req, res, values, errors);

  const user = await User.findOneAndUpdate(
    { _id: req.session.userId! },
    { $set: values },
    {
      runValidators: true,
      projection: { _id: 1 },
    },
  );

  if (!user) return profileNotFound(res);
  return res.redirect(303, "/profile?saved=1");
}

function profileNotFound(res: Response) {
  return res.status(404).render("error", {
    title: "프로필을 찾을 수 없습니다",
    statusCode: 404,
    message: "해당 사용자의 프로필을 찾을 수 없습니다.",
  });
}

/**
 * @route GET /profile/:id
 * @description Show a user's public profile.
 */
export async function showPublicProfile(req: Request, res: Response) {
  const id = req.params.id;
  if (typeof id !== "string" || !mongoose.isObjectIdOrHexString(id))
    return profileNotFound(res);

  const viewer = res.locals.currentUser;
  const isOwnProfile = viewer?._id.toString() === id.toLowerCase();
  const user = isOwnProfile
    ? viewer
    : await User.findById(id)
        .select("name discord_id avatar display_name bio email")
        .lean();

  if (!user) return profileNotFound(res);

  const profile = publicProfile(user);
  res.set("Cache-Control", "no-store");
  return res.render("profiles/public", {
    title: `${profile.name}의 프로필`,
    profile,
    isOwnProfile,
  });
}
