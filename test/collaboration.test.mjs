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
import { validDay, weekStart, moveDay } from "../dist/module/scrum_module.js";

let fixture, owner, member, outsider;
const path = `/project/${projectId}`;
const memberObjectId = () => new mongoose.Types.ObjectId(memberId);
const post = (url, auth, fields = {}) =>
  fixture.request(url, {
    cookie: auth.cookie,
    method: "POST",
    form: { _csrf: auth.csrf, ...fields },
  });
async function invite() {
  assert.equal((await post(path + "/invite", owner)).status, 303);
  const html = await (await fixture.request(path + "/members", { cookie: owner.cookie })).text();
  const link = html.match(/data-invite-path="(\/invite\/[A-Za-z0-9_-]{32})"/)?.[1];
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
    deadline: "2026-12-09T16:30",
    assignee_id: assignee,
  });
  assert.equal(response.status, 303);
  return [...fixture.state.tasks.values()].at(-1);
}
async function createScrum(auth, extra = {}) {
  const response = await post(path + "/scrum", auth, {
    day: "2026-12-09",
    done: "진행한 작업",
    next: "다음 작업",
    blockers: "",
    ...extra,
  });
  assert.equal(response.status, 303);
  return [...fixture.state.scrums.values()].at(-1);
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

  it("keeps legacy projects private and blocks outsiders before task or scrum access", async () => {
    const hidden = await (await fixture.request("/projects", { cookie: outsider.cookie })).text();
    assert.ok(!hidden.includes("팀 협업 확인"));
    for (const endpoint of [
      path,
      path + "/tasks",
      path + "/task",
      path + "/members",
      path + "/scrum",
    ]) {
      assert.equal(
        (await fixture.request(endpoint, { cookie: outsider.cookie })).status,
        404,
        endpoint,
      );
      assert.equal((await fixture.request(endpoint)).status, 302, endpoint);
    }
    assert.equal(
      (await post(path + "/scrum", outsider, { day: "2026-12-09", done: "forged" })).status,
      404,
    );
    assert.equal((await fixture.request("/invite/invalid")).status, 404);
    assert.equal(fixture.state.writes.length, 0);
  });

  it("requires owner and CSRF for invitations, and explicit acceptance for membership", async () => {
    const link = await invite();
    const project = fixture.state.projects.get(projectId);
    assert.match(project.invite_hash, /^[a-f0-9]{64}$/);
    assert.notEqual(project.invite_hash, link.split("/").at(-1));
    assert.equal((await fixture.request(link, { cookie: member.cookie })).status, 200);
    assert.equal(project.members.length, 0);
    assert.equal(
      (await fixture.request(link, { method: "POST", cookie: member.cookie, form: {} })).status,
      403,
    );
    assert.equal((await post(link, member)).status, 303);
    assert.equal((await post(link, member)).status, 303);
    assert.deepEqual(project.members.map(String), [memberId]);
    assert.equal((await post(path + "/invite", member)).status, 403);
    assert.equal((await post(path + "/invite/revoke", member)).status, 403);
    assert.equal(
      (await fixture.request(path + "/invite", { cookie: owner.cookie, method: "POST", form: {} }))
        .status,
      403,
    );
    assert.equal((await fixture.request(path + "/members", { cookie: member.cookie })).status, 200);
    const memberHtml = await (
      await fixture.request(path + "/members", { cookie: member.cookie })
    ).text();
    assert.ok(!memberHtml.includes("data-invite-path"));
  });

  it("preserves an anonymous invite through the login entry without joining automatically", async () => {
    const link = await invite();
    const response = await fixture.request(link);
    assert.equal(response.headers.get("location"), "/login");
    assert.equal(response.status, 302);
    assert.ok(response.headers.getSetCookie().length);
    assert.equal(fixture.state.projects.get(projectId).members.length, 0);
  });

  it("invalidates rotated, revoked and expired links and enforces the member limit", async () => {
    const first = await invite(),
      second = await invite();
    assert.notEqual(first, second);
    assert.equal((await fixture.request(first, { cookie: member.cookie })).status, 404);
    fixture.state.projects.get(projectId).invite_expires_at = new Date(Date.now() - 1000);
    assert.equal((await post(second, member)).status, 404);
    const third = await invite();
    await post(path + "/invite/revoke", owner);
    assert.equal((await fixture.request(third, { cookie: member.cookie })).status, 404);
    const fourth = await invite();
    fixture.state.projects.get(projectId).members = Array.from(
      { length: 50 },
      () => new mongoose.Types.ObjectId(),
    );
    assert.equal((await post(fourth, member)).status, 409);
  });

  it("lists joined projects and shares tasks, assignees and calculated progress", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-09T12:00:00+09:00") });
    fixture.state.projects.get(projectId).created_at = new Date();
    await join();
    const listed = await (await fixture.request("/projects", { cookie: member.cookie })).text();
    assert.ok(listed.includes("팀 협업 확인") && listed.includes("참여 중"));
    const task = await createTask();
    assert.equal(String(task.created_by), memberId);
    assert.equal(String(task.assignee_id), memberId);
    const editPage = await (
      await fixture.request(`/task/${task._id}/edit`, { cookie: owner.cookie })
    ).text();
    assert.ok(editPage.includes("테스트 참여자") && editPage.includes("테스트 소유자"));
    attachCompletionEvidence(task);
    assert.equal(
      (
        await post(`/task/${task._id}?_method=PUT`, owner, {
          version: "0",
          status: "done",
          memo: "공동 작업과 완료 증빙을 확인했습니다.",
        })
      ).status,
      303,
    );
    for (const auth of [owner, member]) {
      const html = await (await fixture.request(path, { cookie: auth.cookie })).text();
      assert.match(html, /role="progressbar"[^>]+aria-valuenow="100"/);
      assert.ok(html.includes("담당 테스트 참여자"));
    }
    for (const route of [
      `/task/${task._id}`,
      `/task/${task._id}/photo`,
      `/task/${task._id}/edit`,
    ]) {
      assert.equal((await fixture.request(route, { cookie: outsider.cookie })).status, 404);
    }
    assert.equal(
      (
        await post(path + "/task", member, {
          title: "Bad",
          deadline: "2026-12-09T12:00",
          assignee_id: outsiderId,
        })
      ).status,
      400,
    );
    assert.equal((await post(path, member, { _method: "DELETE" })).status, 404);
    assert.equal((await fixture.request(path + "/edit", { cookie: member.cookie })).status, 404);
  });

  it("shares dated scrum records while allowing only the author to edit or delete", async () => {
    await join();
    const first = await createScrum(member, {
      done: "<script>team()</script>",
      author_id: ownerId,
    });
    await createScrum(owner, { done: "소유자 기록" });
    assert.equal(String(first.author_id), memberId);
    const html = await (
      await fixture.request(path + "/scrum?week=2026-12-09", { cookie: owner.cookie })
    ).text();
    assert.ok(
      html.includes("&lt;script&gt;team()&lt;/script&gt;") && !html.includes("<script>team()"),
    );
    assert.ok(html.includes("소유자 기록") && html.includes("테스트 참여자"));
    const recordPath = path + `/scrum/${first._id}`;
    assert.equal((await post(recordPath, owner, { _method: "DELETE" })).status, 404);
    assert.equal(
      (
        await post(recordPath, owner, {
          _method: "PUT",
          day: "2026-12-09",
          done: "overwrite",
          version: "0",
        })
      ).status,
      404,
    );
    const update = { _method: "PUT", day: "2026-12-09", done: "수정한 기록", version: "0" };
    assert.equal((await post(recordPath, member, update)).status, 303);
    assert.equal((await post(recordPath, member, update)).status, 409);
    assert.equal((await post(recordPath, member, { _method: "DELETE" })).status, 303);
    assert.equal(fixture.state.scrums.size, 1);
  });

  it("rejects invalid scrum dates, fields and cross-session CSRF", async () => {
    await join();
    for (const values of [
      { day: "2026-02-30", done: "text" },
      { day: "2026-12-09" },
      { day: "2026-12-09", done: "x".repeat(1001) },
      { day: "2026-12-09", blockers: "x".repeat(501) },
    ]) {
      assert.equal((await post(path + "/scrum", member, values)).status, 400);
    }
    assert.equal(
      (
        await post(path + "/scrum", member, {
          _csrf: owner.csrf,
          day: "2026-12-09",
          done: "forged",
        })
      ).status,
      403,
    );
    assert.equal(
      (await fixture.request(path + "/scrum?week=invalid", { cookie: member.cookie })).status,
      400,
    );
    assert.equal(fixture.state.scrums.size, 0);
  });

  it("removes access and assignment together and prevents rejoining with the old link", async () => {
    const oldLink = await join();
    const task = await createTask();
    await createScrum(member);
    assert.equal((await post(path + `/members/${memberId}/remove`, owner)).status, 303);
    assert.equal(task.assignee_id, null);
    assert.equal((await fixture.request(path, { cookie: member.cookie })).status, 404);
    assert.equal(
      (await fixture.request(`/task/${task._id}/photo`, { cookie: member.cookie })).status,
      404,
    );
    assert.equal((await post(oldLink, member)).status, 404);
    assert.equal(fixture.state.scrums.size, 1);
    assert.equal((await post(path + "/leave", owner)).status, 403);
  });

  it("lets a member leave without deleting shared work or scrum history", async () => {
    await join();
    const task = await createTask();
    await createScrum(member);
    assert.equal((await post(path + "/leave", member)).status, 303);
    assert.equal(task.assignee_id, null);
    assert.equal(fixture.state.tasks.size, 1);
    assert.equal(fixture.state.scrums.size, 1);
    assert.equal((await fixture.request(path, { cookie: member.cookie })).status, 404);
  });

  it("rechecks membership before a write and refuses a removed assignee", async () => {
    await join();
    const task = await createTask();
    fixture.state.beforeLock = () => {
      fixture.state.projects.get(projectId).members = [];
    };
    assert.equal(
      (
        await post(`/task/${task._id}?_method=PUT`, member, {
          status: "pending",
          memo: "참여 종료 후 저장 시도",
          version: "0",
        })
      ).status,
      409,
    );
    assert.equal(task.is_done, false);
    fixture.state.projects.get(projectId).members = [memberObjectId()];
    fixture.state.beforeLock = () => {
      fixture.state.projects.get(projectId).members = [];
    };
    assert.equal(
      (await post(`/task/${task._id}?_method=PUT`, owner, { assignee_id: memberId, version: "0" }))
        .status,
      409,
    );
    assert.equal(task.__v, 0);
  });

  it("rolls back all children on project deletion failure and removes scrums on success", async () => {
    await join();
    await createTask();
    await createScrum(member);
    fixture.state.failScrumDelete = true;
    assert.equal((await post(path, owner, { _method: "DELETE" })).status, 500);
    assert.equal(fixture.state.projects.size, 1);
    assert.equal(fixture.state.tasks.size, 1);
    assert.equal(fixture.state.scrums.size, 1);
    fixture.state.failScrumDelete = false;
    assert.equal((await post(path, owner, { _method: "DELETE" })).status, 303);
    assert.equal(
      fixture.state.projects.size + fixture.state.tasks.size + fixture.state.scrums.size,
      0,
    );
  });
});

it("groups scrum weeks by Monday and validates calendar dates", () => {
  assert.equal(validDay("2026-02-30"), false);
  assert.equal(validDay("2028-02-29"), true);
  assert.equal(weekStart("2026-12-13"), "2026-12-07");
  assert.equal(weekStart("2026-12-14"), "2026-12-14");
  assert.equal(moveDay("2026-12-31", 1), "2027-01-01");
});
