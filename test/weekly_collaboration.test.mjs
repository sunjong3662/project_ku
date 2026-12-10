import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  startTeamFixture,
  ownerId,
  memberId,
  outsiderId,
  attachCompletionEvidence,
} from "./helpers/team_fixture.mjs";

let fixture, owner, member, outsider;
const post = (url, auth, fields = {}) =>
  fixture.request(url, {
    cookie: auth.cookie,
    method: "POST",
    form: { _csrf: auth.csrf, ...fields },
  });

async function createProject() {
  const response = await fixture.request("/project", {
    cookie: owner.cookie,
    method: "POST",
    json: {
      _csrf: owner.csrf,
      title: "주차 계획과 팀 협업",
      totalWeeks: "2",
      weekPlan1: ["공동 화면 작성", "첫 주 검토"],
      weekPlan2: ["다음 주 배포 준비"],
      custom_fields: [
        { label: "예산", type: "number", value: 0 },
        { label: "발표 완료", type: "boolean", value: false },
      ],
    },
  });
  assert.equal(response.status, 303);
  return response.headers.get("location").match(/\/project\/([a-f\d]{24})/)[1];
}

async function join(projectPath) {
  assert.equal((await post(projectPath + "/invite", owner)).status, 303);
  const html = await (
    await fixture.request(projectPath + "/members", { cookie: owner.cookie })
  ).text();
  const invite = html.match(/data-invite-path="([^"]+)"/)[1];
  assert.equal((await post(invite, member)).status, 303);
}

describe("Weekly plans with team collaboration", { concurrency: false }, () => {
  beforeEach(async () => {
    fixture = await startTeamFixture();
    owner = await fixture.login(ownerId);
    member = await fixture.login(memberId);
    outsider = await fixture.login(outsiderId);
  });
  afterEach(async () => {
    if (fixture) await fixture.close();
  });

  it("preserves planned weeks and typed fields while members assign, complete and record work", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-09T08:37:45+09:00") });
    const projectId = await createProject();
    const projectPath = "/project/" + projectId;
    const project = fixture.state.projects.get(projectId);
    const tasks = [...fixture.state.tasks.values()].filter(
      (task) => String(task.project_id) === projectId,
    );
    assert.equal(project.total_weeks, 2);
    assert.deepEqual(
      project.custom_fields.map((field) => field.value),
      [0, false],
    );
    assert.deepEqual(
      tasks.map((task) => task.scrum_week),
      [1, 1, 2],
    );
    assert.deepEqual(
      tasks.map((task) => task.deadline.toISOString()),
      ["2026-12-15T15:00:00.000Z", "2026-12-15T15:00:00.000Z", "2026-12-22T15:00:00.000Z"],
    );
    await join(projectPath);
    const task = tasks[0];
    const taskPath = `/task/${task._id}`;
    assert.equal(
      (
        await post(taskPath + "?_method=PUT", member, {
          version: "0",
          assignee_id: memberId,
          status: "pending",
          memo: "함께 만든 화면을 검토 중입니다.",
        })
      ).status,
      303,
    );
    assert.equal(String(task.assignee_id), memberId);
    attachCompletionEvidence(task);
    assert.equal(
      (
        await post(taskPath + "?_method=PUT", member, {
          version: "1",
          assignee_id: memberId,
          status: "done",
          memo: "화면과 첨부 증빙을 확인했습니다.",
        })
      ).status,
      303,
    );
    assert.equal(task.is_done, true);
    assert.equal(task.scrum_week, 1);
    assert.equal(task.completion_deadline.toISOString(), "2026-12-15T15:00:00.000Z");
    assert.equal(
      (
        await post(projectPath + "/scrum", member, {
          day: "2026-12-09",
          done: "첫 주 화면을 완료했습니다.",
          next: "다음 작업 검토",
          blockers: "",
        })
      ).status,
      303,
    );
    assert.equal(fixture.state.scrums.size, 1);
    assert.equal(tasks.length, 3);
    for (const auth of [owner, member]) {
      const html = await (await fixture.request(projectPath, { cookie: auth.cookie })).text();
      assert.ok(html.includes("공동 화면 작성") && html.includes("다음 주 배포 준비"));
      assert.ok(html.includes("테스트 참여자") && html.includes("예산"));
      assert.match(html, /role="progressbar"[^>]+aria-valuenow="33"/);
      const live = await (
        await fixture.request(projectPath + `/live?week=2026-12-09&task=${task._id}`, {
          cookie: auth.cookie,
        })
      ).json();
      assert.equal(live.total, 3);
      assert.equal(live.completed, 1);
      assert.equal(live.percent, 33);
      assert.equal(live.scrumCount, 1);
      assert.ok(live.scrumList.includes("첫 주 화면을 완료했습니다."));
      assert.ok(
        live.taskList.includes("공동 화면 작성") && live.taskList.includes("다음 주 배포 준비"),
      );
      assert.ok(
        live.weeklyTasks.includes("이번 주 작업") && live.weeklyTasks.includes("다음 주 작업"),
      );
      assert.ok(
        live.weeklyTasks.includes("공동 화면 작성") &&
          live.weeklyTasks.includes("다음 주 배포 준비"),
      );
      assert.ok(live.taskGroups.includes("1주차") && live.taskGroups.includes("2주차"));
      assert.ok(live.projectFields.includes("예산") && live.projectFields.includes("0"));
      assert.ok(live.taskDetails.includes("completion-proof.txt"));
      assert.equal(
        (await fixture.request(taskPath + "/attachment", { cookie: auth.cookie })).status,
        200,
      );
    }
    assert.equal(
      (await fixture.request(projectPath + "/live", { cookie: outsider.cookie })).status,
      404,
    );
    assert.equal(
      (await fixture.request(taskPath + "/attachment", { cookie: outsider.cookie })).status,
      404,
    );
    assert.equal(
      (await post(projectPath, member, { _method: "PUT", title: "설정 변경 시도" })).status,
      404,
    );
    assert.equal(project.total_weeks, 2);
    assert.deepEqual(
      project.custom_fields.map((field) => field.value),
      [0, false],
    );
  });

  it("protects the last task in every planned week while retaining independently authored scrum history", async () => {
    const projectId = await createProject();
    const projectPath = "/project/" + projectId;
    await join(projectPath);
    const tasks = [...fixture.state.tasks.values()].filter(
      (task) => String(task.project_id) === projectId,
    );
    const first = tasks[0],
      lastInFirstWeek = tasks[1],
      onlyInSecondWeek = tasks[2];
    assert.equal(
      (await post(projectPath + "/scrum", member, { day: "2026-12-09", done: "첫 주 계획 점검" }))
        .status,
      303,
    );
    assert.equal((await post(`/task/${first._id}?_method=DELETE`, member)).status, 303);
    assert.equal((await post(`/task/${lastInFirstWeek._id}?_method=DELETE`, member)).status, 409);
    assert.equal((await post(`/task/${onlyInSecondWeek._id}?_method=DELETE`, owner)).status, 409);
    const remaining = [...fixture.state.tasks.values()].filter(
      (task) => String(task.project_id) === projectId,
    );
    assert.deepEqual(
      remaining.map((task) => task.scrum_week),
      [1, 2],
    );
    assert.equal(fixture.state.scrums.size, 1);
    assert.equal((await post(projectPath + "/leave", member)).status, 303);
    assert.equal(fixture.state.scrums.size, 1);
    assert.equal(
      (await fixture.request(projectPath + "/scrum", { cookie: member.cookie })).status,
      404,
    );
  });
});
