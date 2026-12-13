import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import methodOverride from "method-override";
import mongoose from "mongoose";
import { authRouter } from "../dist/routers/auth_router.js";
import User from "../dist/models/user_model.js";
import Project from "../dist/models/project_model.js";

const owner = "507f1f77bcf86cd799439011";
const other = "507f1f77bcf86cd799439012";
const original = {
  findById: User.findById,
  update: User.findOneAndUpdate,
  projects: Project.find,
};

let server, baseUrl, users, writes;

async function request(path, { cookie, form, json, ...options } = {}) {
  const headers = {
    ...options.headers,
    ...(cookie ? { cookie } : {}),
  };

  let body;
  if (form) {
    body = new URLSearchParams(form);
    headers["content-type"] = "application/x-www-form-urlencoded";
  }

  if (json) {
    body = JSON.stringify(json);
    headers["content-type"] = "application/json";
  }

  return fetch(baseUrl + path, {
    ...options,
    headers,
    body,
    redirect: "manual",
  });
}

async function authenticated(id = owner) {
  const login = await request("/__test/login", {
    method: "POST",
    form: { id },
  });

  const cookie = login.headers.getSetCookie()[0].split(";", 1)[0];
  const html = await (await request("/profile", { cookie })).text();
  const csrf = html.match(/name="_csrf" value="([a-f0-9]+)"/)?.[1];

  assert.match(csrf, /^[a-f0-9]{64}$/);
  return {
    cookie,
    csrf,
  };
}

async function save(auth, values = {}) {
  return request("/profile", {
    cookie: auth.cookie,
    method: "POST",
    json: {
      _csrf: auth.csrf,
      display_name: "Profile owner",
      bio: "Building a small app",
      ...values,
    },
  });
}

describe("Public profiles", { concurrency: false }, () => {
  beforeEach(async () => {
    users = new Map([
      [
        owner,
        new User({
          _id: owner,
          discord_id: "123456789012345678",
          name: "Discord owner",
          avatar: "a_1269e74af4df7417b13759eae50c83dc",
          email: "existing@example.test",
        }).toObject(),
      ],
      [
        other,
        new User({
          _id: other,
          discord_id: "223456789012345678",
          name: "Other user",
        }).toObject(),
      ],
    ]);

    writes = [];
    User.findById = (id) => ({
      select: (fields) => ({
        lean: async () => {
          const user = users.get(String(id));
          if (!user) return null;

          const selected = new Set(["_id", ...fields.split(" ")]);
          return Object.fromEntries(
            Object.entries(user).filter(([field]) => selected.has(field)),
          );
        },
      }),
    });

    User.findOneAndUpdate = async (filter, update, options) => {
      writes.push({
        filter,
        update,
        options,
      });

      const user = users.get(String(filter._id));
      if (!user) return null;
      const updated = new User({
        ...user,
        ...update.$set,
      });

      await updated.validate();
      users.set(String(filter._id), {
        ...user,
        ...updated.toObject(),
      });

      return updated;
    };

    Project.find = () => assert.fail("Profiles must not query projects");

    const app = express();
    app.set("view engine", "ejs");
    app.set("views", fileURLToPath(new URL("../views", import.meta.url)));
    app.use(express.urlencoded({ extended: false }));
    app.use(express.json());
    app.use(methodOverride("_method"));
    app.use(
      session({
        secret: "isolated-profile-test-secret",
        resave: false,
        saveUninitialized: false,
      }),
    );

    app.use((req, res, next) => {
      res.locals.currentUser = null;
      res.locals.csrfToken = "";
      next();
    });

    app.post("/__test/login", (req, res) => {
      req.session.userId = req.body.id;
      res.sendStatus(204);
    });

    app.use(authRouter);
    app.use((error, req, res, next) =>
      res.status(500).send("Test request failed"),
    );

    server = await new Promise((resolve) => {
      const started = app.listen(0, "127.0.0.1", () => resolve(started));
    });

    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  afterEach(async () => {
    User.findById = original.findById;
    User.findOneAndUpdate = original.update;
    Project.find = original.projects;
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  it(
    "publishes new profiles and requires login and CSRF for editing",
    async () => {
      assert.equal(User.schema.path("profile_public"), undefined);
      assert.equal(Object.hasOwn(users.get(owner), "profile_public"), false);

      const editor = await request("/profile");
      assert.equal(editor.headers.get("location"), "/login");
      assert.equal((await request("/profile/preview")).status, 404);

      assert.equal(
        (
          await request("/profile", {
            method: "POST",
            form: {},
          })
        ).headers.get("location"),
        "/login",
      );

      const publicPage = await request(`/profile/${owner}`);
      assert.equal(publicPage.status, 200);
      assert.match(await publicPage.text(), /Discord owner/);
      const missing = await request("/profile/507f1f77bcf86cd799439013");
      assert.equal(missing.status, 404);
      assert.equal((await request("/profile/invalid-id")).status, 404);

      const auth = await authenticated();

      assert.equal(
        (
          await request("/profile", {
            method: "POST",
            cookie: auth.cookie,
            form: {},
          })
        ).status,
        403,
      );

      assert.equal(writes.length, 0);
    },
  );

  it("returns 404 for the removed profile URLs", async () => {
    for (const id of [owner, "invalid-id"]) {
      const response = await request(`/u/${id}`);
      assert.equal(response.status, 404);
      assert.equal(response.headers.get("location"), null);
    }
  });

  it(
    "keeps the signed-in viewer's navigation across profile pages",
    async () => {
      const auth = await authenticated();

      for (const [path, label, heading] of [
        ["/profile", "내 프로필", "내 프로필"],
        [`/profile/${owner}`, "Discord owner의 프로필", "Discord owner"],
        [`/profile/${other}`, "Other user의 프로필", "Other user"],
      ]) {
        const response = await request(path, { cookie: auth.cookie });

        assert.equal(response.status, 200);

        const html = await response.text();
        const header = html.match(/<header\b[^>]*>(.*?)<\/header>/s)?.[1];
        const sidebar = html.match(/<aside\b[^>]*>(.*?)<\/aside>/s)?.[1];
        const logoutPattern =
          /<form\b[^>]*action="\/logout"[^>]*>(.*?)<\/form>/s;

        const logout = header?.match(logoutPattern)?.[1];
        const profileLinkPattern = /<a\b[^>]*href="\/profile"[^>]*>/;
        const profileLink = sidebar?.match(profileLinkPattern)?.[0];
        const navPattern = /<nav aria-label="현재 위치"[^>]*>([\s\S]*?)<\/nav>/;
        const trail = header?.match(navPattern)?.[1];

        assert.ok(header && profileLink && logout, path);
        assert.match(header, /aria-label="Discord owner님 메뉴"/);
        assert.doesNotMatch(header, /href="\/login"/);
        assert.ok(logout.includes(`name="_csrf" value="${auth.csrf}"`));
        assert.equal(
          profileLink.includes('aria-current="page"'),
          path !== `/profile/${other}`,
        );

        assert.match(html, new RegExp(`<h1\\b[^>]*>\\s*${heading}\\s*</h1>`));
        assert.ok(trail, path);

        const currentPages = [
          ...trail.matchAll(/aria-current="page"[^>]*>(.*?)<\/li>/gs),
        ];

        const labels = currentPages.map((match) =>
          match[1].replace(/<[^>]+>/g, "").trim(),
        );

        assert.deepEqual(labels, [label]);
      }
    },
  );

  it("offers login to a guest visiting a public profile", async () => {
    const response = await request(`/profile/${owner}`);
    const html = await response.text();

    assert.equal(response.status, 200);
    assert.match(html, /<a\b[^>]*href="\/login"[^>]*>\s*로그인\s*<\/a>/);
    assert.doesNotMatch(html, /id="accountMenuButton"|action="\/logout"/);
  });

  it("updates only the session owner's supported fields", async () => {
    const auth = await authenticated();
    const response = await save(auth, {
      _id: other,
      interests: "옛 관심 분야",
      website: "https://example.test/old",
      profile_theme: "violet",
      featured_projects: [other],
      public_email: "obsolete@example.test",
      profile_public: false,
    });

    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), "/profile?saved=1");
    assert.equal(writes.length, 1);
    assert.equal(writes[0].filter._id, owner);
    assert.equal(writes[0].options.runValidators, true);
    assert.deepEqual(writes[0].update, {
      $set: {
        display_name: "Profile owner",
        bio: "Building a small app",
      },
    });

    assert.equal(users.get(other).display_name, "");
    const published = await request(`/profile/${owner}`);
    assert.equal(published.status, 200);
    assert.match(await published.text(), /Building a small app/);

    const edit = await request("/profile", { cookie: auth.cookie });
    const html = await edit.text();

    assert.ok(html.includes("Profile owner님"));
    assert.ok(html.includes('value="Profile owner"'));
    assert.ok(html.includes("Building a small app"));
    assert.match(html, /20\s*\/\s*160/);

    const preview = await request("/profile/preview", { cookie: auth.cookie });
    assert.equal(preview.status, 404);
  });

  it("escapes public profile text and omits private account data", async () => {
    const auth = await authenticated();
    const response = await save(auth, {
      display_name: '<img src=x onerror="alert(1)">',
      bio: "<script>private()</script>",
    });

    assert.equal(response.status, 303);

    users.get(owner).github_access_token = "private-test-credential";
    assert.equal(User.schema.path("github_access_token").options.select, false);
    const published = await request(`/profile/${owner}`);

    assert.equal(published.status, 200);
    assert.equal(published.headers.get("cache-control"), "no-store");
    assert.equal(published.headers.get("set-cookie"), null);

    const html = await published.text();

    assert.ok(html.includes("&lt;img src=x"));
    assert.ok(html.includes("&lt;script&gt;private()&lt;/script&gt;"));
    assert.ok(!html.includes("<script>private()"));
    assert.ok(html.includes(".gif?size=64"));

    for (const hidden of [
      "discord_id",
      "github_access_token",
      "private-test-credential",
      "/auth/github/logout",
      "/task/",
    ]) {
      assert.ok(!html.includes(hidden), hidden);
    }
  });

  it("publishes, preserves and clears the owner's profile email", async () => {
    const auth = await authenticated();
    const contact = "contact+ku@example.test";
    const publicPage = async () => (await request(`/profile/${owner}`)).text();

    const editPage = await request("/profile", { cookie: auth.cookie });
    const editor = await editPage.text();
    assert.match(editor, /name="email"/);
    assert.match(editor, /<label\b[^>]*>\s*이메일 \(선택\)\s*<\/label>/);
    assert.doesNotMatch(editor, /name="public_email"/);
    assert.equal(User.schema.path("public_email"), undefined);

    const previous = users.get(owner).email;
    assert.ok(editor.includes(`value="${previous}"`));
    assert.ok((await publicPage()).includes(previous));

    const emptyProfile = await request(`/profile/${other}`);
    assert.equal(emptyProfile.status, 200);
    assert.doesNotMatch(await emptyProfile.text(), /이메일\s*<\/dt>/);

    const saved = await save(auth, { email: "  " + contact + "  " });
    assert.equal(saved.status, 303);
    assert.equal(users.get(owner).email, contact);
    assert.equal(Object.hasOwn(users.get(owner), "public_email"), false);

    const published = await publicPage();
    assert.ok(published.includes(contact));
    assert.ok(!published.includes(previous));
    assert.match(published, /<dt>\s*이메일\s*<\/dt>/);

    assert.equal((await save(auth, { bio: "New introduction" })).status, 303);
    assert.ok((await publicPage()).includes(contact));

    const edit = await request("/profile", { cookie: auth.cookie });
    assert.ok((await edit.text()).includes(`value="${contact}"`));

    assert.equal((await save(auth, { email: "  " })).status, 303);
    const cleared = await publicPage();
    assert.ok(!cleared.includes(contact));
    assert.doesNotMatch(cleared, /이메일\s*<\/dt>/);
    assert.equal(users.get(owner).email, null);
  });

  it(
    "shares every profile regardless of a legacy visibility value",
    async () => {
      const auth = await authenticated();
      const viewer = await authenticated(other);
      const viewAsOther = () =>
        request(`/profile/${owner}`, { cookie: viewer.cookie });

      for (const legacyValue of [undefined, false, true]) {
        if (legacyValue !== undefined) {
          users.get(owner).profile_public = legacyValue;
        }

        const edit = await request("/profile", { cookie: auth.cookie });
        const html = await edit.text();

        assert.equal(edit.status, 200);
        assert.match(html, /name="display_name"/);
        assert.match(html, /name="bio"/);
        assert.match(html, /action="\/auth\/github"/);
        const editorHeader = html.match(
          /<div class="[^"]*\bcard-header\b[^"]*">([\s\S]*?)<\/div>/,
        )?.[1];

        assert.ok(editorHeader);
        assert.match(editorHeader, /프로필 꾸미기/);
        const publicLink = new RegExp(
          `<a\\b[^>]*href="/profile/${owner}"[^>]*>\\s*내 프로필\\s*</a>`,
        );

        assert.match(editorHeader, publicLink);
        assert.ok(!html.includes("공개 프로필 링크"));
        assert.doesNotMatch(html, /name="profile_public"/);
        assert.doesNotMatch(html, /href="\/profile\/preview"/);
        assert.doesNotMatch(
          html,
          /저장된 프로필 보기|이렇게 보여요|data-profile-card/,
        );

        assert.equal((await request(`/profile/${owner}`)).status, 200);
        assert.equal((await viewAsOther()).status, 200);
      }
    },
  );

  it("rejects invalid profile input without writing", async () => {
    const auth = await authenticated();
    const longDomain = [
      "a".repeat(63),
      "b".repeat(63),
      "c".repeat(57),
      "test",
    ];

    for (const fields of [
      { bio: "x".repeat(161) },
      { display_name: "x".repeat(33) },
      { bio: ["not a string"] },
      { display_name: { name: "nested" } },
      { email: "not-an-email" },
      { email: ["email@example.test"] },
      { email: `${"x".repeat(64)}@${longDomain.join(".")}` },
    ]) {
      const response = await save(auth, fields);

      assert.equal(response.status, 400, JSON.stringify(fields));
      assert.match(await response.text(), /role="alert"/);
    }

    assert.equal(writes.length, 0);
  });

  it("ignores obsolete POST fields even if they are malformed", async () => {
    const auth = await authenticated();
    const response = await save(auth, {
      interests: ["legacy"],
      website: { href: "https://example.test" },
      profile_theme: "unsupported",
      featured_projects: ["invalid-id"],
    });

    assert.equal(response.status, 303);
    assert.equal(writes.length, 1);
    assert.equal(users.get(owner).bio, "Building a small app");
  });

  it("hides stored legacy data on all profile pages", async () => {
    const projectId = new mongoose.Types.ObjectId();
    const legacy = {
      interests: ["LEGACY_INTEREST"],
      website: "https://legacy.example.test/private-page",
      profile_theme: "violet",
      featured_projects: [projectId],
    };

    Object.assign(users.get(owner), legacy);
    const auth = await authenticated();

    for (const path of ["/profile", `/profile/${owner}`]) {
      const response = await request(path, {
        cookie: path === "/profile" ? auth.cookie : undefined,
      });

      assert.equal(response.status, 200);
      const html = await response.text();

      for (const item of [
        ...Object.keys(legacy).map((name) => `name="${name}"`),
        ...legacy.interests,
        legacy.website,
        String(projectId),
        'data-theme="violet"',
        "대표 프로젝트",
        "배너 색",
        "관심 분야",
        "개인 링크",
      ]) {
        assert.ok(!html.includes(item), path + " " + item);
      }
    }
  });
});
