import assert from "node:assert/strict";
import { beforeEach, afterEach, describe, it } from "node:test";
import mongoose from "mongoose";
import {
  startTeamFixture,
  ownerId,
  memberId,
  outsiderId,
  projectId,
  attachCompletionEvidence,
} from "./helpers/team_fixture.mjs";

let fixture, owner, member, outsider;
const path = `/project/${projectId}`;
const memberObjectId = () => new mongoose.Types.ObjectId(memberId);
const post = (url, auth, fields = {}) =>
  fixture.request(url, {
    cookie: auth.cookie,
    method: "POST",
    form: {
      _csrf: auth.csrf,
      ...fields,
    },
  });

async function invite() {
  assert.equal((await post(path + "/invite", owner)).status, 303);

  const html = await (
    await fixture.request(path + "/members", { cookie: owner.cookie })
  ).text();

  const link = html.match(
    /data-invite-path="(\/invite\/[A-Za-z0-9_-]{32})"/,
  )?.[1];

  assert.ok(link);
  return link;
}

async function join(auth = member) {
  const link = await invite();

  assert.equal((await post(link, auth)).status, 303);
  return link;
}

async function createTask(auth = member, assignee = memberId) {
  const response = await post(path + "/task", auth, {
    title: "팀 작업",
    scrum_week: "1",
    assignee_id: assignee,
  });

  assert.equal(response.status, 303);
  return [...fixture.state.tasks.values()].at(-1);
}

describe("Team collaboration", { concurrency: false }, () => {
  beforeEach(async () => {
    fixture = await startTeamFixture();
    owner = await fixture.login(ownerId);
    member = await fixture.login(memberId);
    outsider = await fixture.login(outsiderId);
  });

  afterEach(async () => {
    if (fixture) await fixture.close();
  });

  it("reads form method overrides only from POST query strings", async () => {
    const task = await createTask(owner, ownerId);
    const taskPath = `/task/${task._id}`;
    const writesBefore = fixture.state.writes.length;

    const profile = await post("/profile?_method=PUT", owner);
    assert.equal(profile.status, 404);

    for (const url of [path, taskPath]) {
      const bodyOnly = await post(url, owner, { _method: "DELETE" });
      assert.equal(bodyOnly.status, 404, url);

      const detail = await fixture.request(url + "?_method=DELETE", {
        cookie: owner.cookie,
      });

      assert.equal(detail.status, 200, url);
    }

    assert.equal(fixture.state.writes.length, writesBefore);
  });

  it(
    "keeps legacy projects private and blocks outsiders before project " +
      "or task access",
    async () => {
      const hidden = await (
        await fixture.request("/projects", { cookie: outsider.cookie })
      ).text();

      assert.ok(!hidden.includes("팀 협업 확인"));

      for (const endpoint of [
        path,
        path + "/tasks",
        path + "/task",
        path + "/members",
      ]) {
        assert.equal(
          (await fixture.request(endpoint, { cookie: outsider.cookie })).status,
          404,
          endpoint,
        );

        assert.equal((await fixture.request(endpoint)).status, 302, endpoint);
      }

      assert.equal((await fixture.request("/invite/invalid")).status, 404);
      assert.equal(fixture.state.writes.length, 0);
    },
  );

  it(
    "requires owner and CSRF for invitations, and explicit acceptance " +
      "for membership",
    async () => {
      const link = await invite();
      const project = fixture.state.projects.get(projectId);

      assert.match(project.invite_hash, /^[a-f0-9]{64}$/);
      assert.notEqual(project.invite_hash, link.split("/").at(-1));
      assert.equal(
        (await fixture.request(link, { cookie: member.cookie })).status,
        200,
      );

      assert.equal(project.members.length, 0);
      assert.equal(
        (
          await fixture.request(link, {
            method: "POST",
            cookie: member.cookie,
            form: {},
          })
        ).status,
        403,
      );

      assert.equal((await post(link, member)).status, 303);
      assert.equal((await post(link, member)).status, 303);
      assert.deepEqual(project.members.map(String), [memberId]);
      const writesBefore = fixture.state.writes.length;

      assert.equal((await post(path + "/invite", member)).status, 403);
      const denied = await fixture.request(path + "/invite", {
        cookie: member.cookie,
        method: "DELETE",
        form: { _csrf: member.csrf },
      });

      assert.equal(denied.status, 403);
      for (const method of ["POST", "DELETE"]) {
        const missingToken = await fixture.request(path + "/invite", {
          cookie: owner.cookie,
          method,
          form: {},
        });

        assert.equal(missingToken.status, 403);
      }

      assert.equal((await post(path + "/invite/revoke", owner)).status, 404);
      assert.equal(fixture.state.writes.length, writesBefore);

      for (const viewer of [owner, member]) {
        const page = await fixture.request(path + "/members", {
          cookie: viewer.cookie,
        });

        assert.equal(page.status, 200);
        const html = await page.text();
        for (const [id, name] of [
          [ownerId, "테스트 소유자"],
          [memberId, "테스트 참여자"],
        ]) {
          const profileLink = new RegExp(
            `<a\\b[^>]*href="/profile/${id}"[^>]*>([\\s\\S]*?)</a>`,
          );

          const label = html.match(profileLink)?.[1];
          assert.equal(label?.replace(/<[^>]+>/g, "").trim(), name);
        }

        const revokeAction = `action="${path}/invite?_method=DELETE"`;

        assert.equal(html.includes(revokeAction), viewer === owner);
        if (viewer === member) assert.ok(!html.includes("data-invite-path"));
      }

      const revoked = await fixture.request(path + "/invite", {
        cookie: owner.cookie,
        method: "DELETE",
        form: { _csrf: owner.csrf },
      });

      assert.equal(revoked.status, 303);
      assert.equal((await post(link, outsider)).status, 404);
      assert.deepEqual(project.members.map(String), [memberId]);
    },
  );

  it(
    "preserves an anonymous invite through the login entry without " +
      "joining automatically",
    async () => {
      const link = await invite();
      const response = await fixture.request(link);

      assert.equal(response.headers.get("location"), "/login");
      assert.equal(response.status, 302);
      assert.ok(response.headers.getSetCookie().length);
      assert.equal(fixture.state.projects.get(projectId).members.length, 0);
    },
  );

  it(
    "invalidates rotated, revoked and expired links and enforces the " +
      "member limit",
    async () => {
      const first = await invite(),
        second = await invite();

      assert.notEqual(first, second);
      assert.equal(
        (await fixture.request(first, { cookie: member.cookie })).status,
        404,
      );

      fixture.state.projects.get(projectId).invite_expires_at = new Date(
        Date.now() - 1000,
      );

      assert.equal((await post(second, member)).status, 404);

      const third = await invite();
      const revoked = await post(path + "/invite?_method=DELETE", owner);

      assert.equal(revoked.status, 303);
      assert.equal(
        (await fixture.request(third, { cookie: member.cookie })).status,
        404,
      );

      const fourth = await invite();
      fixture.state.projects.get(projectId).members = Array.from(
        { length: 50 },
        () => new mongoose.Types.ObjectId(),
      );

      assert.equal((await post(fourth, member)).status, 409);
    },
  );

  it(
    "lists joined projects and shares tasks, assignees and calculated progress",
    async (t) => {
      t.mock.timers.enable({
        apis: ["Date"],
        now: Date.parse("2026-12-09T12:00:00+09:00"),
      });

      fixture.state.projects.get(projectId).created_at = new Date();
      await join();
      const listed = await (
        await fixture.request("/projects", { cookie: member.cookie })
      ).text();

      assert.ok(listed.includes("팀 협업 확인") && listed.includes("참여 중"));

      const task = await createTask();

      assert.equal(String(task.created_by), memberId);
      assert.equal(String(task.assignee_id), memberId);
      assert.equal(task.scrum_week, 1);
      assert.equal(task.deadline.toISOString(), "2026-12-15T15:00:00.000Z");

      const editPage = await (
        await fixture.request(
          `/task/${task._id}/edit`,
          { cookie: owner.cookie },
        )
      ).text();

      assert.ok(
        editPage.includes("테스트 참여자") &&
          editPage.includes("테스트 소유자"),
      );

      attachCompletionEvidence(task);

      assert.equal(
        (
          await post(`/task/${task._id}/complete`, owner, {
            version: "0",
            memo: "공동 작업과 완료 증빙을 확인했습니다.",
          })
        ).status,
        303,
      );

      for (const auth of [owner, member]) {
        const html = await (
          await fixture.request(path, { cookie: auth.cookie })
        ).text();

        assert.match(html, /role="progressbar"[^>]+aria-valuenow="100"/);
        assert.ok(html.includes("담당 테스트 참여자"));
      }

      for (const route of [
        `/task/${task._id}`,
        `/task/${task._id}/photo`,
        `/task/${task._id}/edit`,
      ]) {
        assert.equal(
          (await fixture.request(route, { cookie: outsider.cookie })).status,
          404,
        );
      }

      assert.equal(
        (
          await post(path + "/task", member, {
            title: "Bad",
            scrum_week: "1",
            assignee_id: outsiderId,
          })
        ).status,
        400,
      );

      assert.equal(
        (await post(path + "?_method=DELETE", member)).status,
        404,
      );

      assert.equal(
        (await fixture.request(path + "/edit", { cookie: member.cookie }))
          .status,
        404,
      );
    },
  );

  it(
    "removes reporting and live endpoints from project navigation and routes",
    async () => {
      const options = { cookie: owner.cookie };
      const page = await fixture.request(path, options);

      assert.equal(page.status, 200);
      assert.doesNotMatch(
        await page.text(),
        /\/scrum|project-live\.js|data-project-live/,
      );

      for (const suffix of [
        "/events",
        "/live",
        "/scrum",
        `/scrum/${memberId}/edit`,
      ]) {
        const response = await fixture.request(path + suffix, options);

        assert.equal(response.status, 404, suffix);
      }

      assert.equal((await post(path + "/scrum", owner)).status, 404);

      for (const method of ["PUT", "DELETE"]) {
        const response = await post(
          path + `/scrum/${memberId}?_method=${method}`,
          owner,
        );

        assert.equal(response.status, 404, method);
      }

      assert.equal(fixture.state.writes.length, 0);
    },
  );

  it("uses a legacy project's ID to date week 52", async () => {
    const project = fixture.state.projects.get(projectId);
    delete project.created_at;
    assert.equal(project.total_weeks, undefined);

    const fields = {
      title: "마지막 주차",
      scrum_week: "53",
    };

    assert.equal((await post(path + "/task", owner, fields)).status, 400);
    fields.scrum_week = "52";
    assert.equal((await post(path + "/task", owner, fields)).status, 303);

    const task = [...fixture.state.tasks.values()].at(-1);
    assert.equal(task.scrum_week, 52);
    assert.equal(task.deadline.toISOString(), "2013-10-16T15:00:00.000Z");
  });

  it(
    "removes access and assignment together and prevents rejoining with " +
      "the old link",
    async () => {
      const oldLink = await join();
      const task = await createTask();
      const members = path + "/members";
      const memberPath = `${members}/${memberId}`;
      const removalForm = memberPath + "?_method=DELETE";
      const ownerForm = `${members}/${ownerId}?_method=DELETE`;
      const writesBefore = fixture.state.writes.length;

      for (const [id, actor, token, status] of [
        [memberId, owner, "", 403],
        [memberId, member, member.csrf, 403],
        [memberId, outsider, outsider.csrf, 404],
        [ownerId, owner, owner.csrf, 403],
      ]) {
        const denied = await fixture.request(`${members}/${id}`, {
          cookie: actor.cookie,
          method: "DELETE",
          form: { _csrf: token },
        });

        assert.equal(denied.status, status);
      }

      assert.equal((await post(memberPath + "/remove", owner)).status, 404);
      assert.equal(fixture.state.writes.length, writesBefore);
      for (const actor of [owner, member]) {
        const page = await fixture.request(members, { cookie: actor.cookie });
        const html = await page.text();

        assert.equal(html.includes(`action="${removalForm}"`), actor === owner);
        assert.ok(!html.includes(`action="${ownerForm}"`));
      }

      const removed = await post(removalForm, owner);

      assert.equal(removed.status, 303);
      assert.equal(removed.headers.get("location"), members + "?removed=1");
      assert.equal(task.assignee_id, null);
      assert.equal(
        (await fixture.request(path, { cookie: member.cookie })).status,
        404,
      );

      assert.equal(
        (
          await fixture.request(
            `/task/${task._id}/photo`,
            { cookie: member.cookie },
          )
        ).status,
        404,
      );

      assert.equal((await post(oldLink, member)).status, 404);
      assert.equal((await post(path + "/leave", owner)).status, 403);
    },
  );

  it("lets a member leave without deleting shared work", async () => {
    await join();
    const task = await createTask();

    assert.equal((await post(path + "/leave", member)).status, 303);
    assert.equal(task.assignee_id, null);
    assert.equal(fixture.state.tasks.size, 1);
    assert.equal(
      (await fixture.request(path, { cookie: member.cookie })).status,
      404,
    );
  });

  it(
    "rechecks membership before a write and refuses a removed assignee",
    async () => {
      await join();
      const task = await createTask();
      attachCompletionEvidence(task);
      fixture.state.beforeLock = () => {
        fixture.state.projects.get(projectId).members = [];
      };

      assert.equal(
        (
          await post(`/task/${task._id}/complete`, member, {
            memo: "참여 종료 후 저장 시도",
            version: "0",
          })
        ).status,
        409,
      );

      assert.equal(task.is_done, false);
      assert.equal(fixture.state.beforeLock, null);

      fixture.state.projects.get(projectId).members = [memberObjectId()];
      fixture.state.beforeLock = () => {
        fixture.state.projects.get(projectId).members = [];
      };

      assert.equal(
        (
          await post(`/task/${task._id}?_method=PUT`, owner, {
            assignee_id: memberId,
            version: "0",
          })
        ).status,
        409,
      );

      assert.equal(task.__v, 0);
    },
  );

  it(
    "rolls back all children on project deletion failure and removes " +
      "legacy reports on success",
    async () => {
      await join();
      await createTask();
      fixture.state.legacyScrums.set("old", { project_id: projectId });
      fixture.state.failLegacyDelete = true;

      assert.equal(
        (await post(path + "?_method=DELETE", owner)).status,
        500,
      );

      assert.equal(fixture.state.projects.size, 1);
      assert.equal(fixture.state.tasks.size, 1);
      assert.equal(fixture.state.legacyScrums.size, 1);

      fixture.state.failLegacyDelete = false;

      assert.equal(
        (await post(path + "?_method=DELETE", owner)).status,
        303,
      );

      assert.equal(
        fixture.state.projects.size +
          fixture.state.tasks.size +
          fixture.state.legacyScrums.size,
        0,
      );
    },
  );
});
