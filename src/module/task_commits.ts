import { Types, type ClientSession } from "mongoose";
import Task from "../models/task_model.js";
import { weekDeadline } from "./project_weeks.js";

type Id = Types.ObjectId | string;

type TaskDates = {
  _id: Id;
  createdAt?: Date | null | undefined;
  scrum_week?: number | null | undefined;
};

type ProjectDates = {
  _id: Id;
  created_at?: Date | null | undefined;
};

export function taskCommitStart(task: TaskDates, project: ProjectDates): Date {
  const week = task.scrum_week;
  if (week == null) {
    return task.createdAt ?? new Types.ObjectId(task._id).getTimestamp();
  }

  const createdAt =
    project.created_at ?? new Types.ObjectId(project._id).getTimestamp();

  return week === 1 ? createdAt : weekDeadline(createdAt, week - 1);
}

export function savedCommitSha(value: string) {
  return /^[a-f0-9]{40}(?=:|$)/i.exec(value)?.[0]?.toLowerCase();
}

export async function otherTaskCommitShas(
  projectId: Id,
  taskId: Id,
  session?: ClientSession,
) {
  const query = Task.find({
    project_id: projectId,
    _id: { $ne: taskId },
    "commits.0": { $exists: true },
  }).select("commits -_id");

  if (session) query.session(session);
  const tasks = await query.lean();

  const shas = new Set<string>();

  for (const task of tasks) {
    for (const commit of task.commits ?? []) {
      const sha = savedCommitSha(commit);
      if (sha) shas.add(sha);
    }
  }

  return shas;
}
