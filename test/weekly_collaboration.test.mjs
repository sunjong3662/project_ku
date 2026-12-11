import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import Task from "../dist/models/task_model.js";
import {
  startTeamFixture,
  projectId,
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
    form: {
      _csrf: auth.csrf,
      ...fields,
    },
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
        {
          label: "예산",
          type: "number",
          value: 0,
        },
        {
          label: "발표 완료",
          type: "boolean",
          value: false,
        },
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

  it(
    "preserves planned weeks and typed fields while members assign and " +
      "complete work",
    async (t) => {
      t.mock.timers.enable({
        apis: ["Date"],
        now: Date.parse("2026-12-09T08:37:45+09:00"),
      });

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
        [
          "2026-12-15T15:00:00.000Z",
          "2026-12-15T15:00:00.000Z",
          "2026-12-22T15:00:00.000Z",
        ],
      );

      await join(projectPath);
      const task = tasks[0];
      const taskPath = `/task/${task._id}`;

      assert.equal(
        (
          await post(taskPath + "?_method=PUT", member, {
            version: "0",
            assignee_id: memberId,
          })
        ).status,
        303,
      );

      assert.equal(String(task.assignee_id), memberId);

      attachCompletionEvidence(task);

      assert.equal(
        (
          await post(taskPath + "/complete", member, {
            version: "1",
            memo: "화면과 첨부 증빙을 확인했습니다.",
          })
        ).status,
        303,
      );

      assert.equal(task.is_done, true);
      assert.equal(task.scrum_week, 1);
      assert.equal(
        task.completion_deadline.toISOString(),
        "2026-12-15T15:00:00.000Z",
      );

      assert.equal(tasks.length, 3);

      for (const auth of [owner, member]) {
        const html = await (
          await fixture.request(projectPath, { cookie: auth.cookie })
        ).text();

        assert.ok(
          html.includes("공동 화면 작성") && html.includes("다음 주 배포 준비"),
        );

        assert.ok(html.includes("테스트 참여자") && html.includes("예산"));
        assert.ok(!html.includes(`href="${projectPath}/task"`));
        assert.match(html, /role="progressbar"[^>]+aria-valuenow="33"/);
        assert.ok(
          html.includes("이번 주 작업") && html.includes("다음 주 작업"),
        );

        const list = await fixture.request(
          projectPath + "/tasks",
          { cookie: auth.cookie },
        );

        assert.equal(list.status, 200);

        const groups = await list.text();

        assert.ok(groups.includes(`href="${projectPath}/task"`));
        assert.ok(groups.includes("1주차") && groups.includes("2주차"));

        const details = await fixture.request(
          taskPath,
          { cookie: auth.cookie },
        );

        assert.equal(details.status, 200);
        assert.ok((await details.text()).includes("completion-proof.txt"));
        assert.equal(
          (
            await fixture.request(
              taskPath + "/attachment",
              { cookie: auth.cookie },
            )
          ).status,
          200,
        );

      }

      assert.equal(
        (await fixture.request(projectPath, { cookie: outsider.cookie }))
          .status,
        404,
      );

      assert.equal(
        (
          await fixture.request(
            taskPath + "/attachment",
            { cookie: outsider.cookie },
          )
        ).status,
        404,
      );

      assert.equal(
        (
          await post(projectPath + "?_method=PUT", member, {
            title: "설정 변경 시도",
          })
        ).status,
        404,
      );

      assert.equal(project.total_weeks, 2);
      assert.deepEqual(
        project.custom_fields.map((field) => field.value),
        [0, false],
      );

    },
  );

  it("limits new tasks to the project's planned weeks", async (t) => {
    t.mock.timers.enable({
      apis: ["Date"],
      now: Date.parse("2026-12-08T16:25:00Z"),
    });

    const projectId = await createProject();
    const projectPath = "/project/" + projectId;
    await join(projectPath);
    const url = projectPath + "/task";
    t.mock.timers.setTime(Date.parse("2026-12-15T15:00:00Z"));

    const page = await fixture.request(url, { cookie: member.cookie });
    assert.equal(page.status, 200);
    const html = await page.text();
    const select = html.match(
      /<select\b[^>]*name="scrum_week"[^>]*>([\s\S]*?)<\/select>/,
    );

    assert.ok(select);
    const options = [...select[1].matchAll(/<option value="(\d+)"([^>]*)>/g)];
    assert.deepEqual(options.map((option) => option[1]), ["1", "2"]);
    assert.match(options[1][2], /\bselected\b/);
    assert.doesNotMatch(html, /name="deadline"/);

    const fields = {
      title: "추가 주간 작업",
      deadline: "2099-01-01T02:00",
      assignee_id: memberId,
    };

    const before = fixture.state.tasks.size;
    for (const week of [undefined, "0", "3", "-1", "1.5", "abc", ["1", "2"]]) {
      const invalid = await fixture.request(url, {
        method: "POST",
        cookie: member.cookie,
        json: {
          ...fields,
          _csrf: member.csrf,
          scrum_week: week,
        },
      });

      assert.equal(invalid.status, 400, String(week));
    }
    assert.equal(fixture.state.tasks.size, before);

    const added = await post(url, member, {
      ...fields,
      scrum_week: "2",
    });

    assert.equal(added.status, 303);
    const row = [...fixture.state.tasks.values()].find(
      (task) => task.title === fields.title,
    );

    assert.equal(row.scrum_week, 2);
    assert.equal(String(row.assignee_id), memberId);
    assert.equal(row.deadline.toISOString(), "2026-12-22T15:00:00.000Z");
  });

  it("protects the last task in every planned week", async () => {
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
      (await post(`/task/${first._id}?_method=DELETE`, member)).status,
      303,
    );

    assert.equal(
      (await post(`/task/${lastInFirstWeek._id}?_method=DELETE`, member))
        .status,
      409,
    );

    assert.equal(
      (await post(`/task/${onlyInSecondWeek._id}?_method=DELETE`, owner))
        .status,
      409,
    );

    const remaining = [...fixture.state.tasks.values()].filter(
      (task) => String(task.project_id) === projectId,
    );

    assert.deepEqual(
      remaining.map((task) => task.scrum_week),
      [1, 2],
    );

    assert.equal((await post(projectPath + "/leave", member)).status, 303);
    assert.equal(
      (await fixture.request(projectPath, { cookie: member.cookie })).status,
      404,
    );

  });

  it("preserves a task moved to another week during deletion", async (t) => {
    for (const title of ["이동할 작업", "기존 주차에 남을 작업"]) {
      const created = await post(`/project/${projectId}/task`, owner, {
        title,
        scrum_week: "1",
      });

      assert.equal(created.status, 303);
    }
    const [task] = fixture.state.tasks.values();
    const path = `/task/${task._id}`;
    const findTask = Task.findById.bind(Task);
    t.mock.method(Task, "findById", async (id) => {
      const snapshot = await findTask(id);
      const moved = await post(path + "?_method=PUT", owner, {
        scrum_week: "2",
      });

      assert.equal(moved.status, 303);
      return snapshot;
    }, { times: 1 });

    const deleted = await post(path + "?_method=DELETE", owner);
    assert.equal(deleted.status, 409);
    assert.equal(fixture.state.tasks.get(String(task._id)).scrum_week, 2);
    assert.equal(fixture.state.tasks.size, 2);
  });

});
