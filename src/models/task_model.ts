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
    assignee_id: {
      type: SchemaTypes.ObjectId,
      ref: "User",
      default: null,
    },
    created_by: {
      type: SchemaTypes.ObjectId,
      ref: "User",
    },
    updated_by: {
      type: SchemaTypes.ObjectId,
      ref: "User",
    },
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
      data: {
        type: Buffer,
        select: false,
      },
      contentType: String,
    },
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
type CompletionFields = Pick<
  InstanceType<typeof Task>,
  "is_done" | "complete_date" | "deadline" | "completion_deadline"
>;

export function taskCompletion(task: CompletionFields, done = task.is_done) {
  if (!done) return null;
  const completedAt = task.is_done ? task.complete_date : new Date();
  if (!completedAt) return null;

  const completionDeadline = task.is_done
    ? task.completion_deadline ?? task.deadline
    : task.deadline;

  return {
    completedAt,
    deadline: completionDeadline,
    late: completedAt > completionDeadline,
  };
}
