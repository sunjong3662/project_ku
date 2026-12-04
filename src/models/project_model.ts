import mongoose from "mongoose";

export const isGithubRepositoryUrl = (value: string) => {
    if (!value) {
        return true;
    }

    try {
        const url = new URL(value);
        return url.protocol === "https:"
            && url.hostname === "github.com"
            && !url.port && !url.username && !url.password
            && !url.search && !url.hash
            && /^\/[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+\/?$/.test(url.pathname)
            && ![".", ".."].includes(url.pathname.split("/")[2] ?? "");
    } catch {
        return false;
    }
};

type ProjectData = {
    owner_id: mongoose.Types.ObjectId;
    title: string;
    description: string;
    git_repo_url: string;
    created_at: Date;
    updated_at: Date;
};

const projectSchema = new mongoose.Schema<ProjectData>({
    owner_id: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    title: { type: String, required: true, trim: true, maxlength: 100 },
    description: { type: String, trim: true, maxlength: 2000, default: "" },
    git_repo_url: {
        type: String,
        trim: true,
        maxlength: 300,
        default: "",
        validate: isGithubRepositoryUrl,
    },
}, {
    timestamps: { createdAt: "created_at", updatedAt: "updated_at" },
});

projectSchema.index({ owner_id: 1, created_at: -1 });

const Project = mongoose.model("Project", projectSchema);

export default Project;
