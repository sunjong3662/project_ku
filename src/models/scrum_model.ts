import { Schema, model } from "mongoose";

const scrumSchema = new Schema(
  {
    project_id: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    author_id: { type: Schema.Types.ObjectId, ref: "User", required: true },
    author_name: { type: String, required: true },
    day: { type: String, required: true },
    done: { type: String, maxlength: 1000, default: "" },
    next: { type: String, maxlength: 1000, default: "" },
    blockers: { type: String, maxlength: 500, default: "" },
  },
  { timestamps: true },
);

scrumSchema.index({ project_id: 1, day: -1, createdAt: -1 });
export default model("Scrum", scrumSchema);
