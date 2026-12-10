import { Schema, SchemaTypes, model } from "mongoose";

const task = new Schema(
  {
    project_id: {
      type: SchemaTypes.ObjectId,
      ref: "Project",
      index: true,
      required: true,
    },
    scrum_week: {
      type: Number,
      min: 1,
    },
    title: {
      type: String,
      trim: true,
      maxlength: 100,
      required: true,
    },
    memo: {
      type: String,
      maxlength: 500,
    },
    assignee_id: { type: SchemaTypes.ObjectId, ref: "User", default: null },
    created_by: { type: SchemaTypes.ObjectId, ref: "User" },
    updated_by: { type: SchemaTypes.ObjectId, ref: "User" },
    is_done: {
      type: Boolean,
      required: true,
      default: false,
    },
    deadline: {
      type: Date,
      required: true,
    },
    photo: {
      data: { type: Buffer, select: false },
      contentType: String,
    },
    photo_url: String,
    attachment: {
      filename: String,
      data: {
        type: Buffer,
        select: false,
      },
    },
    complete_date: Date,
    completion_deadline: Date,
    commits: [String],
  },
  { timestamps: true },
);

const Task = model("Task", task);
export default Task;

type CompletionFields = Pick<
  InstanceType<typeof Task>,
  "is_done" | "complete_date" | "deadline" | "completion_deadline"
>;

export function taskCompletion(
  task: CompletionFields,
  done = task.is_done,
  deadline = task.deadline,
) {
  if (!done) return null;
  const completedAt = task.is_done ? task.complete_date : new Date();
  if (!completedAt) return null;

  // 완료와 동시에 마감을 바꾸면 변경 전후 중 먼저 도래한 기한을 적용한다.
  let completionDeadline = task.deadline;
  if (task.is_done) {
    // 기준 마감이 저장되기 전 완료한 작업은 기존 마감으로 판정한다.
    completionDeadline = task.completion_deadline ?? task.deadline;
  } else if (deadline < task.deadline) {
    completionDeadline = deadline;
  }

  return {
    completedAt,
    deadline: completionDeadline,
    late: completedAt > completionDeadline,
  };
}
