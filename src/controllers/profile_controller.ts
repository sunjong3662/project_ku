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
  const github = Boolean(req.session.githubAccessToken);
  const notice = req.query.saved === "1" ? "프로필을 저장했습니다." : "";
  const githubNotice =
    github && req.query.github === "1" ? "GitHub에 연동했습니다." : "";

  return res.status(Object.keys(errors).length ? 400 : 200).render("profile", {
    title: "내 프로필",
    github,
    hasRepoScope: req.session.githubHasRepoScope,
    notice,
    githubNotice,
    errors,
    values: values || {
      display_name: user.display_name || "",
      bio: user.bio || "",
    },
    profile: publicProfile(user),
    publicPath: `/u/${user._id}`,
    isPublic: user.profile_public === true,
  });

}

/**
 * @route GET /profile
 * @description Show the profile editor.
 */
export function showProfilePage(req: Request, res: Response) {
  return renderProfile(req, res);
}

/**
 * @route POST /profile
 * @description Save the display name and bio.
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
    message: "공개된 프로필이 없거나 비공개로 전환되었습니다.",
  });

}

function renderPublicProfile(
  res: Response,
  profile: ReturnType<typeof publicProfile>,
  preview: boolean,
) {
  res.set("Cache-Control", "no-store");
  return res.render("profiles/public", {
    title: `${profile.name}의 프로필`,
    profile,
    preview,
  });

}

/**
 * @route GET /u/:id
 * @description Show a user's public profile.
 */
export async function showPublicProfile(req: Request, res: Response) {
  const id = req.params.id;
  if (typeof id !== "string" || !mongoose.isObjectIdOrHexString(id))
    return profileNotFound(res);

  const user = await User.findOne({
    _id: id,
    profile_public: true,
  })
    .select("name discord_id avatar display_name bio")
    .lean();

  if (!user) return profileNotFound(res);
  return renderPublicProfile(res, publicProfile(user), false);
}

/**
 * @route GET /profile/preview
 * @description Preview the user's saved profile.
 */
export function showProfilePreview(req: Request, res: Response) {
  return renderPublicProfile(res, publicProfile(res.locals.currentUser), true);
}
