import type { Request, Response } from "express";
import mongoose from "mongoose";
import Project from "../models/project_model.js";
import Scrum from "../models/scrum_model.js";
import { lockProject } from "../module/project_access.js";
import { notifyProject } from "../module/project_events.js";
import { koreanDay, validDay, weekStart, moveDay } from "../module/scrum_module.js";

type ScrumValues = { day: string; done: string; next: string; blockers: string };
const missing = (res: Response) =>
  res.status(404).render("error", {
    title: "스크럼을 찾을 수 없습니다",
    statusCode: 404,
    message: "기록이 없거나 수정 권한이 없습니다.",
  });

function readForm(body: Record<string, unknown>) {
  const values = {
    day: typeof body.day === "string" ? body.day : koreanDay(),
    done: typeof body.done === "string" ? body.done.trim() : "",
    next: typeof body.next === "string" ? body.next.trim() : "",
    blockers: typeof body.blockers === "string" ? body.blockers.trim() : "",
  };
  const errors: Record<string, string> = {};
  if (!validDay(body.day)) errors.day = "기록 날짜를 확인해주세요.";
  for (const [field, limit] of [
    ["done", 1000],
    ["next", 1000],
    ["blockers", 500],
  ] as const) {
    if (
      (body[field] !== undefined && typeof body[field] !== "string") ||
      values[field].length > limit
    ) {
      errors[field] = `${limit}자 이하의 글로 입력해주세요.`;
    }
  }
  if (!values.done && !values.next && !values.blockers)
    errors.done = "진행한 일·다음 할 일·막힌 점 중 하나 이상 적어주세요.";
  return { values, errors };
}

async function renderPage(
  req: Request,
  res: Response,
  values?: ScrumValues,
  errors: Record<string, string> = {},
  edit?: InstanceType<typeof Scrum>,
) {
  const requested = req.query.week;
  if (requested !== undefined && !validDay(requested))
    return res.status(400).render("error", {
      title: "날짜를 확인해주세요",
      statusCode: 400,
      message: "주간 조회 날짜가 올바르지 않습니다.",
    });
  let selectedDay: string;
  if (validDay(requested)) {
    selectedDay = requested;
  } else if (values?.day && validDay(values.day)) {
    selectedDay = values.day;
  } else {
    selectedDay = koreanDay();
  }
  const start = weekStart(selectedDay);
  const rows = await Scrum.find({
    project_id: res.locals.project._id,
    day: { $gte: start, $lt: moveDay(start, 7) },
  })
    .sort({ day: -1, createdAt: -1 })
    .lean();
  let notice = "";
  if (req.query.saved === "1") {
    notice = "스크럼을 저장했습니다.";
  } else if (req.query.deleted === "1") {
    notice = "스크럼을 삭제했습니다.";
  }
  return res.status(Object.keys(errors).length ? 400 : 200).render("projects/scrum", {
    title: "프로젝트 스크럼",
    project: res.locals.project,
    rows,
    errors,
    edit: edit || null,
    values: values || { day: koreanDay(), done: "", next: "", blockers: "" },
    start,
    end: moveDay(start, 6),
    previous: moveDay(start, -7),
    nextWeek: moveDay(start, 7),
    notice,
  });
}

export const showScrum = (req: Request, res: Response) => renderPage(req, res);

export async function createScrum(req: Request, res: Response) {
  const { values, errors } = readForm(req.body || {});
  if (Object.keys(errors).length) return renderPage(req, res, values, errors);
  const created = await Project.db.transaction(async (session) => {
    if (!(await lockProject(res.locals.project._id, req.session.userId!, session))) return false;
    await Scrum.create(
      [
        {
          ...values,
          project_id: res.locals.project._id,
          author_id: new mongoose.Types.ObjectId(req.session.userId!),
          author_name: res.locals.currentUser.name,
        },
      ],
      { session },
    );
    return true;
  });
  if (!created) return missing(res);
  notifyProject(res.locals.project._id);
  return res.redirect(
    303,
    `/project/${res.locals.project._id}/scrum?week=${weekStart(values.day)}&saved=1`,
  );
}

async function ownScrum(req: Request, res: Response) {
  const id = req.params.scrumId;
  if (typeof id !== "string" || !mongoose.isObjectIdOrHexString(id)) return null;
  return Scrum.findOne({ _id: id, project_id: res.locals.project._id, author_id: req.session.userId! });
}

export async function editScrumPage(req: Request, res: Response) {
  const record = await ownScrum(req, res);
  if (!record) return missing(res);
  return renderPage(
    req,
    res,
    { day: record.day, done: record.done, next: record.next, blockers: record.blockers },
    {},
    record,
  );
}

export async function updateScrum(req: Request, res: Response) {
  const record = await ownScrum(req, res);
  if (!record) return missing(res);
  const { values, errors } = readForm(req.body || {});
  if (Object.keys(errors).length) return renderPage(req, res, values, errors, record);
  const version = record.__v || 0;
  const updated = await Project.db.transaction(async (session) => {
    if (!(await lockProject(res.locals.project._id, req.session.userId!, session))) return null;
    if (req.body.version !== String(version)) return null;
    return Scrum.findOneAndUpdate(
      {
        _id: record._id,
        project_id: res.locals.project._id,
        author_id: req.session.userId!,
        __v: version === 0 ? { $in: [0, null] } : version,
      },
      { $set: values, $inc: { __v: 1 } },
      { session, runValidators: true },
    );
  });
  if (!updated)
    return res.status(409).render("error", {
      title: "기록이 변경되었습니다",
      statusCode: 409,
      message: "스크럼을 다시 열고 최신 내용에서 수정해주세요.",
    });
  notifyProject(res.locals.project._id);
  return res.redirect(
    303,
    `/project/${res.locals.project._id}/scrum?week=${weekStart(values.day)}&saved=1`,
  );
}

export async function deleteScrum(req: Request, res: Response) {
  const record = await ownScrum(req, res);
  if (!record) return missing(res);
  const removed = await Project.db.transaction(async (session) => {
    if (!(await lockProject(res.locals.project._id, req.session.userId!, session))) return null;
    return Scrum.findOneAndDelete(
      { _id: record._id, project_id: res.locals.project._id, author_id: req.session.userId! },
      { session },
    );
  });
  if (!removed) return missing(res);
  notifyProject(res.locals.project._id);
  return res.redirect(
    303,
    `/project/${res.locals.project._id}/scrum?week=${weekStart(record.day)}&deleted=1`,
  );
}
