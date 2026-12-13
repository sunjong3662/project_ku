import type { ClientSession, Types } from "mongoose";
import Task from "../models/task_model.js";

const weekInMs = 7 * 24 * 60 * 60 * 1000;
const kstOffsetMs = 9 * 60 * 60 * 1000;

function projectStartMs(createdAt: Date) {
  const koreanDate = new Date(createdAt.getTime() + kstOffsetMs);
  return koreanDate.setUTCHours(0, 0, 0, 0) - kstOffsetMs;
}

export function weekDeadline(createdAt: Date, week: number) {
  return new Date(projectStartMs(createdAt) + week * weekInMs);
}

export function currentProjectWeek(createdAt: Date, now: Date) {
  const elapsed = now.getTime() - projectStartMs(createdAt);
  return Math.max(1, Math.floor(elapsed / weekInMs) + 1);
}

export function parseWeekPlan(raw: unknown) {
  const entries: unknown[] =
    typeof raw === "string"
      ? raw.split(/\r\n|[\r\n]/)
      : Array.isArray(raw)
        ? raw
        : [];

  const titles = entries
    .filter((entry): entry is string => typeof entry === "string")
    .map((title) => title.trim())
    .map((title) => title.trim())
    .filter(Boolean);

  const invalidEntry = entries.some(
    (entry) => typeof entry !== "string" || /[\r\n]/.test(entry),
  );

  let error = "";

  if (invalidEntry) {
    error = "각 작업에 제목을 하나씩 입력해주세요.";
  } else if (!titles.length || titles.length > 20) {
    error = "작업을 1개 이상 20개 이하로 추가해주세요.";
  } else if (titles.some((title) => title.length > 100)) {
  } else if (titles.some((title) => title.length > 100)) {
    error = "각 작업 제목은 100자 이하로 입력해주세요.";
  }

  return {
    titles,
    error,
  };
}

export async function createWeeklyTasks(
  projectId: Types.ObjectId,
  createdAt: Date,
  plans: string[][],
  session: ClientSession,
) {
  const tasks = plans.flatMap((titles, index) => {
    const week = index + 1;
    const deadline = weekDeadline(createdAt, week);
    return titles.map((title) => ({
    return titles.map((title) => ({
      project_id: projectId,
      scrum_week: week,
      title,
      deadline,
    }));
  });

  await Task.insertMany(tasks, {
    session,
    ordered: true,
  });
}
