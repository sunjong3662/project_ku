import type { ClientSession } from "mongoose";
import mongoose from "mongoose";
import Project from "../models/project_model.js";
import User from "../models/user_model.js";
import { getDiscordAvatarUrl } from "./discord_module.js";

type TeamProject = {
  owner_id: unknown;
  members?: unknown[];
};

export function projectAccessFilter(
  userId: string,
  projectId?: string | mongoose.Types.ObjectId,
) {
  return {
    ...(projectId ? { _id: projectId } : {}),
    $or: [{ owner_id: userId }, { members: userId }],
  };

}

export function isProjectOwner(project: TeamProject, userId: unknown) {
  return String(project.owner_id) === String(userId);
}

export function projectMemberIds(project: TeamProject) {
  return [
    ...new Set([
      String(project.owner_id),
      ...(project.members || []).map(String),
    ]),
  ];

}

export async function projectPeople(
  project: TeamProject,
  currentUser: {
    _id: unknown;
    name: string;
    avatarUrl?: string | null;
  },
) {
  const ids = projectMemberIds(project);
  if (ids.length === 1 && ids[0] === String(currentUser._id)) {
    return [
      {
        id: ids[0]!,
        name: currentUser.name,
        avatarUrl: currentUser.avatarUrl || null,
        owner: true,
      },
    ];

  }
  const users = await User.find({ _id: { $in: ids } })
    .select("name display_name discord_id avatar")
    .lean();

  const people = [];

  for (const id of ids) {
    const user = users.find((user) => String(user._id) === id);
    if (!user) continue;
    people.push({
      id,
      name: user.display_name || user.name,
      avatarUrl: getDiscordAvatarUrl(user.discord_id, user.avatar),
      owner: id === String(project.owner_id),
    });

  }
  return people;
}

// 삭제·탈퇴와 쓰기가 겹칠 때도 현재 구성원인지 트랜잭션 안에서 확인합니다.
export function lockProject(
  projectId: mongoose.Types.ObjectId | string,
  userId: string,
  session: ClientSession,
) {
  return Project.findOneAndUpdate(
    projectAccessFilter(userId, projectId),
    { $inc: { __v: 1 } },
    { session },
  );

}
