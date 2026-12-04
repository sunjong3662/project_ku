import type { Request, Response, NextFunction } from "express";
import mongoose from "mongoose";
import Project, { isGithubRepositoryUrl } from "../models/project_model.js";

// 폼에서 수정할 수 있는 값만 골라서 사용합니다.
const readProjectForm = (body: Record<string, unknown> = {}) => {
    const values = {
        title: typeof body.title === "string" ? body.title.trim() : "",
        description: typeof body.description === "string" ? body.description.trim() : "",
        git_repo_url: typeof body.git_repo_url === "string" ? body.git_repo_url.trim() : "",
    };
    let error = "";

    if (typeof body.title !== "string"
        || (body.description !== undefined && typeof body.description !== "string")
        || (body.git_repo_url !== undefined && typeof body.git_repo_url !== "string")) {
        error = "입력 내용을 확인해주세요.";
    } else if (!values.title || values.title.length > 100) {
        error = "프로젝트명은 1자 이상 100자 이하로 입력해주세요.";
    } else if (values.description.length > 2000) {
        error = "프로젝트 설명은 2000자 이하로 입력해주세요.";
    } else if (values.git_repo_url.length > 300 || !isGithubRepositoryUrl(values.git_repo_url)) {
        error = "GitHub 저장소 주소는 https://github.com/사용자/저장소 형식으로 입력해주세요.";
    }

    return { values, error };
};

const projectNotFound = (res: Response) => res.status(404).render("error", {
    title: "프로젝트를 찾을 수 없습니다",
    statusCode: 404,
    message: "프로젝트가 없거나 접근할 수 없습니다.",
});

// [GET] /projects
export const getProjects = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const projects = await Project.find({ owner_id: new mongoose.Types.ObjectId(req.session.userId!) })
            .sort({ created_at: -1 }).lean();
        res.render("projects/index", {
            title: "내 프로젝트들",
            projects,
            notice: req.query.deleted === "1" ? "프로젝트를 삭제했습니다." : "",
        });
    } catch (err) {
        next(err);
    }
};

// [GET] /project
export const newProject = (req: Request, res: Response) => {
    res.render("projects/form", {
        title: "새 프로젝트",
        project: null,
        values: { title: "", description: "", git_repo_url: "" },
        error: "",
        mode: "create",
    });
};

// [POST] /project
export const createProject = async (req: Request, res: Response, next: NextFunction) => {
    const { values, error } = readProjectForm(req.body ?? {});
    if (error) {
        return res.status(400).render("projects/form", {
            title: "새 프로젝트", project: null, values, error, mode: "create",
        });
    }

    try {
        const project = await Project.create({
            ...values, owner_id: new mongoose.Types.ObjectId(req.session.userId!),
        });
        res.redirect(303, `/project/${project._id}?created=1`);
    } catch (err) {
        next(err);
    }
};

// [GET] /project/:id
export const getProject = async (req: Request, res: Response, next: NextFunction) => {
    const id = req.params.id;
    if (typeof id !== "string" || !mongoose.isObjectIdOrHexString(id)) {
        return projectNotFound(res);
    }

    try {
        const project = await Project.findOne({ _id: new mongoose.Types.ObjectId(id), owner_id: new mongoose.Types.ObjectId(req.session.userId!) }).lean();
        if (!project) {
            return projectNotFound(res);
        }
        let notice = "";
        if (req.query.created === "1") notice = "프로젝트를 만들었습니다.";
        if (req.query.updated === "1") notice = "프로젝트를 수정했습니다.";
        res.render("projects/show", { title: project.title, project, notice });
    } catch (err) {
        next(err);
    }
};

// [GET] /project/:id/edit
export const editProject = async (req: Request, res: Response, next: NextFunction) => {
    const id = req.params.id;
    if (typeof id !== "string" || !mongoose.isObjectIdOrHexString(id)) {
        return projectNotFound(res);
    }

    try {
        const project = await Project.findOne({ _id: new mongoose.Types.ObjectId(id), owner_id: new mongoose.Types.ObjectId(req.session.userId!) }).lean();
        if (!project) {
            return projectNotFound(res);
        }
        res.render("projects/form", {
            title: "프로젝트 수정", project, values: project, error: "", mode: "edit",
        });
    } catch (err) {
        next(err);
    }
};

// [PUT] /project/:id
export const updateProject = async (req: Request, res: Response, next: NextFunction) => {
    const id = req.params.id;
    if (typeof id !== "string" || !mongoose.isObjectIdOrHexString(id)) {
        return projectNotFound(res);
    }

    try {
        // 폼 오류가 있어도 다른 사용자의 프로젝트는 먼저 차단합니다.
        const project = await Project.findOne({ _id: new mongoose.Types.ObjectId(id), owner_id: new mongoose.Types.ObjectId(req.session.userId!) }).lean();
        if (!project) {
            return projectNotFound(res);
        }
        const { values, error } = readProjectForm(req.body ?? {});
        if (error) {
            return res.status(400).render("projects/form", {
                title: "프로젝트 수정", project, values, error, mode: "edit",
            });
        }

        const updatedProject = await Project.findOneAndUpdate(
            { _id: new mongoose.Types.ObjectId(id), owner_id: new mongoose.Types.ObjectId(req.session.userId!) },
            { $set: values },
            { returnDocument: "after", runValidators: true },
        );
        if (!updatedProject) {
            return projectNotFound(res);
        }
        res.redirect(303, `/project/${id}?updated=1`);
    } catch (err) {
        next(err);
    }
};

// [DELETE] /project/:id
export const deleteProject = async (req: Request, res: Response, next: NextFunction) => {
    const id = req.params.id;
    if (typeof id !== "string" || !mongoose.isObjectIdOrHexString(id)) {
        return projectNotFound(res);
    }

    try {
        const project = await Project.findOneAndDelete({ _id: new mongoose.Types.ObjectId(id), owner_id: new mongoose.Types.ObjectId(req.session.userId!) });
        if (!project) {
            return projectNotFound(res);
        }
        res.redirect(303, "/projects?deleted=1");
    } catch (err) {
        next(err);
    }
};
