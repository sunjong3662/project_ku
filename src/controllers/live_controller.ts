import type { Request, Response } from "express";
import mongoose from "mongoose";
import Project from "../models/project_model.js";
import Task from "../models/task_model.js";
import Scrum from "../models/scrum_model.js";
import { projectAccessFilter, projectPeople } from "../module/project_access.js";
import { watchProject } from "../module/project_events.js";
import { koreanDay, validDay, weekStart, moveDay } from "../module/scrum_module.js";

async function hasLiveAccess(req: Request, projectId: string, userId: string) {
  const loggedIn = await new Promise<boolean>(resolve => {
    req.session.reload(error => resolve(!error && req.session.userId === userId));
  });
  return Boolean(loggedIn && await Project.findOne(projectAccessFilter(userId, projectId)).select("_id").lean());
}

export function streamProject(req: Request, res: Response) {
  const projectId = String(res.locals.project._id);
  const userId = req.session.userId!;
  let closed = false, checking = false, pending = false, changed = false;
  let heartbeat: ReturnType<typeof setInterval>;
  let stopWatching = () => {};

  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    stopWatching();
  };
  // 알림 내용에는 작업·스크럼·사용자 정보를 싣지 않습니다.
  const send = (name: string) => res.write(`event: ${name}\ndata: {}\n\n`);
  const refresh = async (notify = true) => {
    pending = true;
    changed ||= notify;
    if (checking || closed) return;
    checking = true;
    try {
      while (pending && !closed) {
        pending = false;
        const emitChange = changed;
        changed = false;
        const member = await hasLiveAccess(req, projectId, userId);
        if (closed) break;
        if (!member) {
          send("access-lost");
          close();
          res.end();
          break;
        }
        // 느린 연결에 알림을 계속 쌓지 않고 재연결 후 최신 자료를 받게 합니다.
        if (res.writableLength > 64 * 1024) {
          close();
          res.end();
          break;
        }
        if (emitChange) send("change");
        else res.write(": heartbeat\n\n");
      }
    } catch {
      if (!closed) { close(); res.end(); }
    } finally { checking = false; }
  };

  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-store",
    "Connection": "keep-alive", "X-Accel-Buffering": "no" });
  stopWatching = watchProject(projectId, () => { void refresh(); });
  res.on("close", close);
  res.flushHeaders();
  res.write("retry: 3000\n\n");
  heartbeat = setInterval(() => { void refresh(false); }, 15_000);
  heartbeat.unref();
}

const renderPart = (res: Response, view: string, values: Record<string, unknown>) =>
  new Promise<string>((resolve, reject) => {
    res.render(view, values, (error, html) => error ? reject(error) : resolve(html));
  });

export async function getProjectLive(req: Request, res: Response) {
  const project = res.locals.project;
  const userId = req.session.userId!;
  const requestedWeek = req.query.week;
  const taskId = req.query.task;
  const scrumId = req.query.scrum;
  if ((requestedWeek !== undefined && !validDay(requestedWeek))
      || [taskId, scrumId].some(value => value !== undefined &&
        (typeof value !== "string" || !mongoose.isObjectIdOrHexString(value)))) {
    return res.status(400).json({ error: "조회할 날짜와 기록을 확인해주세요." });
  }
  const start = weekStart(validDay(requestedWeek) ? requestedWeek : koreanDay());
  const [people, tasks, rows, task, record] = await Promise.all([
    projectPeople(project, res.locals.currentUser),
    Task.find({ project_id: project._id }).select("title deadline complete_date is_done assignee_id").sort({ deadline: 1 }).lean(),
    Scrum.find({ project_id: project._id, day: { $gte: start, $lt: moveDay(start, 7) } }).sort({ day: -1, createdAt: -1 }).lean(),
    taskId ? Task.findOne({ _id: taskId, project_id: project._id }).select("-photo.data").lean() : null,
    scrumId ? Scrum.findOne({ _id: scrumId, project_id: project._id, author_id: req.session.userId! }).select("__v").lean() : null,
  ]);
  const assignedTasks = tasks.map(task => ({ ...task,
    assigneeName: people.find(person => person.id === String(task.assignee_id))?.name || "미지정" }));
  const assigneeName = people.find(person => person.id === String(task?.assignee_id))?.name || "미지정";
  const [taskList, progress, scrumList, members, taskDetails, projectFields] = await Promise.all([
    renderPart(res, "partials/task_list", { tasks: assignedTasks }),
    renderPart(res, "partials/project_progress", { tasks }),
    renderPart(res, "partials/scrum_records", { rows, project }),
    renderPart(res, "partials/member_list", { people, project, isOwner: res.locals.isOwner }),
    task ? renderPart(res, "partials/task_details", { task, assigneeName }) : "",
    renderPart(res, "partials/project_fields", { project }),
  ]);
  const completed = tasks.filter(task => task.is_done).length;
  if (!await hasLiveAccess(req, String(project._id), userId)) {
    return res.status(403).json({ error: "프로젝트 참여 상태가 변경되었습니다." });
  }
  return res.json({ projectTitle: project.title, people: people.map(({ id, name, owner }) => ({ id, name, owner })),
    total: tasks.length, completed, percent: tasks.length ? Math.round(completed / tasks.length * 100) : 0,
    scrumCount: rows.length, taskList, progress, scrumList, members, taskDetails, projectFields,
    task: task ? { id: String(task._id), title: task.title, done: task.is_done, version: task.__v ?? 0 } : null,
    scrum: record ? { version: record.__v ?? 0 } : null,
  });
}
