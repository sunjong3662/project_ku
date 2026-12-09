import { Schema, SchemaTypes, model } from "mongoose";

const task = new Schema({
  project_id: {
    type: SchemaTypes.ObjectId,
    ref: "Project",
    index: true,
    required: true
  },
  title: {
    type: String,
    trim: true,
    maxlength: 100,
    required: true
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
    default: false
  },
  deadline: {
    type: Date,
    required: true
  },
  photo: {
    data: { type: Buffer, select: false },
    contentType: String,
  },
  photo_url: String,
  complete_date: Date,
  commits: [String]
}, { timestamps: true });

const Task = model("Task", task);
export default Task;
