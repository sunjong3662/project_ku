import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import mongoose from "mongoose";
import { authRouter } from "../dist/routers/auth_router.js";
import User from "../dist/models/user_model.js";
import Project from "../dist/models/project_model.js";

const owner = "507f1f77bcf86cd799439011";
const other = "507f1f77bcf86cd799439012";
const original = { findById: User.findById, findOne: User.findOne,
    update: User.findOneAndUpdate, projects: Project.find };
let server, baseUrl, users, projects, writes, publicReads;

async function request(path, { cookie, form, json, ...options } = {}) {
    const headers = { ...options.headers, ...(cookie ? { cookie } : {}) };
    let body;
    if (form) { body = new URLSearchParams(form); headers["content-type"] = "application/x-www-form-urlencoded"; }
    if (json) { body = JSON.stringify(json); headers["content-type"] = "application/json"; }
    return fetch(baseUrl + path, { ...options, headers, body, redirect: "manual" });
}

async function authenticated() {
    const login = await request("/__test/login", { method: "POST" });
    const cookie = login.headers.getSetCookie()[0].split(";", 1)[0];
    const html = await (await request("/profile", { cookie })).text();
    const csrf = html.match(/name="_csrf" value="([a-f0-9]+)"/)?.[1];
    assert.match(csrf, /^[a-f0-9]{64}$/);
    return { cookie, csrf };
}

async function save(auth, values = {}) {
    return request("/profile", { cookie: auth.cookie, method: "POST", json: {
        _csrf: auth.csrf, display_name: "Profile owner", bio: "Building a small app",
        interests: "웹, 디자인", website: "https://example.test/about", profile_theme: "blue",
        featured_projects: [], ...values,
    } });
}

function addProject(userId, title) {
    const project = { _id: new mongoose.Types.ObjectId(), owner_id: new mongoose.Types.ObjectId(userId),
        title, description: `Description of ${title}`, git_repo: "example/project" };
    projects.push(project);
    return String(project._id);
}

describe("Public profiles", { concurrency: false }, () => {
    beforeEach(async () => {
        users = new Map([[owner, new User({ _id: owner, discord_id: "123456789012345678",
            name: "Discord owner", avatar: "a_1269e74af4df7417b13759eae50c83dc",
            email: "private-email@example.test" }).toObject()]]);
        projects = []; writes = []; publicReads = [];
        User.findById = id => ({ select: () => ({ lean: async () => users.get(String(id)) || null }) });
        User.findOne = filter => ({ select: () => ({ lean: async () => {
            publicReads.push(filter);
            const user = users.get(String(filter._id));
            return user?.profile_public === filter.profile_public ? user : null;
        } }) });
        User.findOneAndUpdate = async (filter, update, options) => {
            writes.push({ filter, update, options });
            const user = users.get(String(filter._id));
            if (!user) return null;
            const updated = new User({ ...user, ...update.$set });
            await updated.validate();
            users.set(String(filter._id), updated.toObject());
            return updated;
        };
        Project.find = filter => {
            const result = projects.filter(project => String(project.owner_id) === String(filter.owner_id)
                && (!filter._id || filter._id.$in.map(String).includes(String(project._id))));
            const query = { select: () => query, sort: () => query, lean: async () => result };
            return query;
        };
        const app = express();
        app.set("view engine", "ejs");
        app.set("views", fileURLToPath(new URL("../views", import.meta.url)));
        app.use(express.urlencoded({ extended: false }));
        app.use(express.json());
        app.use(session({ secret: "isolated-profile-test-secret", resave: false, saveUninitialized: false }));
        app.use((req, res, next) => { res.locals.currentUser = null; res.locals.csrfToken = ""; next(); });
        app.post("/__test/login", (req, res) => { req.session.userId = owner; res.sendStatus(204); });
        app.use(authRouter);
        app.use((error, req, res, next) => res.status(500).send("Test request failed"));
        server = await new Promise(resolve => { const started = app.listen(0, "127.0.0.1", () => resolve(started)); });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });
    afterEach(async () => {
        User.findById = original.findById; User.findOne = original.findOne;
        User.findOneAndUpdate = original.update; Project.find = original.projects;
        if (server) await new Promise(resolve => server.close(resolve));
    });

    it("defaults to private and requires login and CSRF for editing", async () => {
        assert.equal(users.get(owner).profile_public, false);
        for (const path of ["/profile", "/profile/preview"]) {
            assert.equal((await request(path)).headers.get("location"), "/login");
        }
        assert.equal((await request("/profile", { method: "POST", form: {} })).headers.get("location"), "/login");
        assert.equal((await request(`/u/${owner}`)).status, 404);
        assert.equal((await request("/u/invalid-id")).status, 404);
        const auth = await authenticated();
        assert.equal((await request("/profile", { method: "POST", cookie: auth.cookie, form: {} })).status, 403);
        assert.equal(writes.length, 0);
    });

    it("persists customization for the session owner while keeping it private", async () => {
        const auth = await authenticated();
        const project = addProject(owner, "My selected project");
        const response = await save(auth, { _id: other, featured_projects: [project], interests: "웹, 디자인, 웹" });
        assert.equal(response.status, 303);
        assert.equal(response.headers.get("location"), "/profile?saved=1");
        assert.equal(writes[0].filter._id, owner);
        assert.equal(writes[0].options.runValidators, true);
        assert.deepEqual(users.get(owner).interests, ["웹", "디자인"]);
        assert.equal(users.get(owner).profile_public, false);
        assert.equal((await request(`/u/${owner}`)).status, 404);
        const html = await (await request("/profile", { cookie: auth.cookie })).text();
        assert.ok(html.includes("Profile owner님"));
        assert.ok(html.includes('value="Profile owner"'));
        const preview = await request("/profile/preview", { cookie: auth.cookie });
        assert.equal(preview.status, 200);
        assert.ok((await preview.text()).includes("My selected project"));
    });

    it("publishes only chosen profile fields and owned, selected projects", async () => {
        const auth = await authenticated();
        const first = addProject(owner, "Selected first");
        const second = addProject(owner, "Selected second");
        addProject(owner, "HIDDEN_UNSELECTED_PROJECT");
        const foreign = addProject(other, "HIDDEN_OTHER_OWNER_PROJECT");
        assert.equal((await save(auth, { profile_public: "1", featured_projects: [second, first],
            display_name: '<img src=x onerror="alert(1)">', bio: "<script>private()</script>" })).status, 303);
        // A stale or corrupted selection still cannot expose another owner's project.
        users.get(owner).featured_projects.push(new mongoose.Types.ObjectId(foreign));
        const response = await request(`/u/${owner}`);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.equal(response.headers.get("set-cookie"), null);
        const html = await response.text();
        assert.ok(html.includes("&lt;img src=x"));
        assert.ok(html.includes("&lt;script&gt;private()&lt;/script&gt;"));
        assert.ok(!html.includes('<script>private()'));
        assert.ok(html.indexOf("Selected second") < html.indexOf("Selected first"));
        for (const hidden of ["HIDDEN_UNSELECTED_PROJECT", "HIDDEN_OTHER_OWNER_PROJECT", "private-email@example.test",
            "discord_id", "githubAccessToken", "/logout-github", "/task/"]) assert.ok(!html.includes(hidden), hidden);
        assert.ok(html.includes('.gif?size=64'));
        assert.ok(html.includes('rel="noopener noreferrer"'));
        assert.ok(publicReads.every(filter => filter.profile_public === true));
    });

    it("stops anonymous access immediately when the owner disables publication", async () => {
        const auth = await authenticated();
        await save(auth, { profile_public: "1" });
        assert.equal((await request(`/u/${owner}`)).status, 200);
        await save(auth);
        assert.equal((await request(`/u/${owner}`)).status, 404);
        assert.equal((await request("/profile/preview", { cookie: auth.cookie })).status, 200);
    });

    it("rejects invalid fields and unsafe URLs without writing", async () => {
        const auth = await authenticated();
        for (const fields of [{ bio: "x".repeat(161) }, { display_name: "x".repeat(33) },
            { interests: "a,b,c,d,e,f" }, { interests: "x".repeat(16) },
            { website: "javascript:alert(1)" }, { website: "https://user:password@example.test" },
            { website: { href: "https://example.test" } }, { profile_theme: "url(https://example.test)" },
            { profile_public: ["1", "0"] }]) {
            assert.equal((await save(auth, fields)).status, 400, JSON.stringify(fields));
        }
        assert.equal(writes.length, 0);
    });

    it("rejects other owners, malformed IDs and more than three featured projects", async () => {
        const auth = await authenticated();
        const foreign = addProject(other, "Other project");
        const own = Array.from({ length: 4 }, (_, i) => addProject(owner, `Own ${i}`));
        for (const selected of [[foreign], ["not-an-id"], own, [{}]]) {
            assert.equal((await save(auth, { featured_projects: selected })).status, 400);
        }
        assert.equal(writes.length, 0);
    });

    it("does not render an unsafe website or theme from legacy data", async () => {
        const user = users.get(owner);
        user.profile_public = true;
        user.website = "javascript:alert(1)";
        user.profile_theme = 'green" onmouseover="alert(1)';
        const html = await (await request(`/u/${owner}`)).text();
        assert.ok(!html.includes("javascript:"));
        assert.ok(!html.includes("onmouseover"));
        assert.ok(html.includes('data-theme="green"'));
    });
});
