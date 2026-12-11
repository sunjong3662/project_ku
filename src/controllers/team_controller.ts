import { createHash, randomBytes } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import mongoose from "mongoose";
import Project from "../models/project_model.js";
import Task from "../models/task_model.js";
import {
  isProjectOwner,
  projectMemberIds,
  projectPeople,
} from "../module/project_access.js";

const validToken = (token: unknown): token is string =>
  typeof token === "string" && /^[A-Za-z0-9_-]{32}$/.test(token);

const tokenHash = (token: string) =>
  createHash("sha256").update(token).digest("hex");

const inviteNotFound = (res: Response) =>
  res.status(404).render("error", {
    title: "초대를 확인할 수 없습니다",
    statusCode: 404,
    message:
      "초대 링크가 만료되었거나 폐기되었습니다. 소유자에게 새 링크를 요청해주세요.",
  });

async function findInvite(token: unknown) {
  return validToken(token)
    ? Project.findOne({
        invite_hash: tokenHash(token),
        invite_expires_at: { $gt: new Date() },
      }).select("+invite_hash +invite_expires_at")
    : null;

}

/**
 * @route GET /invite/:token
 * @route POST /invite/:token
 * @description Remember the invite for use after sign-in.
 */
export function rememberInvite(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  res.set("Referrer-Policy", "no-referrer");
  if (!validToken(req.params.token)) return inviteNotFound(res);
  if (!req.session.userId) req.session.pendingInvite = req.params.token;
  next();
}

/**
 * @route GET /project/:id/members
 * @description List project members.
 */
export async function showMembers(req: Request, res: Response) {
  const project = res.locals.project;
  const isOwner = isProjectOwner(project, req.session.userId);
  let invitePath = "";
  let inviteExpires: Date | undefined;

  if (isOwner) {
    const current = await Project.findOne({
      _id: project._id,
      owner_id: req.session.userId!,
    }).select("+invite_hash +invite_expires_at");

    const saved = req.session.projectInvite;

    if (current?.invite_expires_at && current.invite_expires_at > new Date()) {
      inviteExpires = current.invite_expires_at;
      if (
        saved?.projectId === String(project._id) &&
        validToken(saved.token) &&
        tokenHash(saved.token) === current.invite_hash
      )
        invitePath = `/invite/${saved.token}`;

    }
  }
  res.set("Referrer-Policy", "no-referrer");
  return res.render("projects/members", {
    title: "프로젝트 구성원",
    project,
    isOwner,
    people: await projectPeople(project, res.locals.currentUser),
    invitePath,
    inviteExpires,
    notice:
      req.query.invite === "1"
        ? "새 초대 링크를 만들었습니다. 기존 링크는 사용할 수 없습니다."
        : req.query.revoked === "1"
          ? "초대 링크를 폐기했습니다."
          : req.query.removed === "1"
            ? "구성원을 내보냈습니다."
            : "",
  });

}

/**
 * @route POST /project/:id/invite
 * @description Generate a new invite link.
 */
export async function createInvite(req: Request, res: Response) {
  const token = randomBytes(24).toString("base64url");
  const updated = await Project.findOneAndUpdate(
    {
      _id: res.locals.project._id,
      owner_id: req.session.userId!,
    },
    {
      $set: {
        invite_hash: tokenHash(token),
        invite_expires_at: new Date(Date.now() + 7 * 86400_000),
      },
      $inc: { __v: 1 },
    },
  );

  if (!updated) return inviteNotFound(res);
  req.session.projectInvite = {
    projectId: String(updated._id),
    token,
  };

  return res.redirect(303, `/project/${updated._id}/members?invite=1`);
}

/**
 * @route POST /project/:id/invite/revoke
 * @description Revoke the current invite link.
 */
export async function revokeInvite(req: Request, res: Response) {
  const updated = await Project.findOneAndUpdate(
    {
      _id: res.locals.project._id,
      owner_id: req.session.userId!,
    },
    {
      $unset: {
        invite_hash: 1,
        invite_expires_at: 1,
      },
      $inc: { __v: 1 },
    },
  );

  if (!updated) return inviteNotFound(res);
  if (req.session.projectInvite?.projectId === String(updated._id))
    delete req.session.projectInvite;

  return res.redirect(303, `/project/${updated._id}/members?revoked=1`);
}

/**
 * @route GET /invite/:token
 * @description Show the project invitation.
 */
export async function showInvite(req: Request, res: Response) {
  const project = await findInvite(req.params.token);
  if (!project) return inviteNotFound(res);
  if (projectMemberIds(project).includes(req.session.userId!))
    return res.redirect(`/project/${project._id}`);

  return res.render("projects/invite", {
    title: "프로젝트 초대",
    project,
    token: req.params.token,
  });

}

/**
 * @route POST /invite/:token
 * @description Join the project using the invite.
 */
export async function acceptInvite(req: Request, res: Response) {
  const token = req.params.token;
  const project = await findInvite(token);

  if (!project || !validToken(token)) return inviteNotFound(res);
  if (projectMemberIds(project).includes(req.session.userId!))
    return res.redirect(303, `/project/${project._id}`);

  const joined = await Project.findOneAndUpdate(
    {
      _id: project._id,
      invite_hash: tokenHash(token),
      invite_expires_at: { $gt: new Date() },
      owner_id: { $ne: req.session.userId! },
      members: { $ne: req.session.userId! },
      "members.49": { $exists: false },
    },
    {
      $addToSet: { members: req.session.userId! },
      $inc: { __v: 1 },
    },
  );

  if (!joined)
    return res.status(409).render("error", {
      title: "참여 상태가 변경되었습니다",
      statusCode: 409,
      message:
        "참여 가능한 인원은 최대 50명입니다. 초대 링크와 구성원 상태를 다시 확인해주세요.",
    });

  delete req.session.pendingInvite;
  return res.redirect(303, `/project/${joined._id}?joined=1`);
}

async function removePerson(req: Request, res: Response, self: boolean) {
  const project = res.locals.project;
  const target = self ? req.session.userId! : req.params.userId;

  if (
    typeof target !== "string" ||
    !mongoose.isObjectIdOrHexString(target) ||
    String(project.owner_id) === target
  )
    return res.sendStatus(403);

  const removed = await Project.db.transaction(async (session) => {
    const updated = await Project.findOneAndUpdate(
      {
        _id: project._id,
        ...(self ? {} : { owner_id: req.session.userId! }),
        members: target,
      },
      {
        $pull: { members: target },
        $inc: { __v: 1 },
        ...(!self
          ? {
              $unset: {
                invite_hash: 1,
                invite_expires_at: 1,
              },
            }
          : {}),
      },
      { session },
    );

    if (!updated) return false;
    await Task.updateMany(
      {
        project_id: project._id,
        assignee_id: target,
      },
      {
        $set: { assignee_id: null },
        $inc: { __v: 1 },
      },
      { session },
    );

    return true;
  });

  if (!removed) return res.sendStatus(404);
  if (!self && req.session.projectInvite?.projectId === String(project._id))
    delete req.session.projectInvite;

  return res.redirect(
    303,
    self ? "/projects?left=1" : `/project/${project._id}/members?removed=1`,
  );

}

/**
 * @route POST /project/:id/members/:userId/remove
 * @description Remove a project member.
 */
export const removeMember = (req: Request, res: Response) =>
  removePerson(req, res, false);

/**
 * @route POST /project/:id/leave
 * @description Leave the project.
 */
export const leaveProject = (req: Request, res: Response) =>
  removePerson(req, res, true);
