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
import { watchProject } from "../dist/module/project_events.js";

let fixture, owner, member, outsider;
const streams = [];
const path = `/project/${projectId}`;
const post = (url, auth, fields = {}) =>
  fixture.request(url, {
    cookie: auth.cookie,
    method: "POST",
    form: { _csrf: auth.csrf, ...fields },
  });
const snapshot = (auth, query = "") =>
  fixture.request(path + "/live?week=2026-12-09" + query, { cookie: auth.cookie });
async function createTask(auth = member) {
  assert.equal(
    (
      await post(path + "/task", auth, {
        title: "공동 작업",
        deadline: "2026-12-10T18:00",
        assignee_id: memberId,
      })
    ).status,
    303,
  );
  return [...fixture.state.tasks.values()].at(-1);
}
async function createScrum(auth = member, done = "공유 기록") {
  assert.equal((await post(path + "/scrum", auth, { day: "2026-12-09", done })).status, 303);
  return [...fixture.state.scrums.values()].at(-1);
}
async function connect(auth, projectPath = path) {
  const controller = new AbortController();
  const response = await fixture.request(projectPath + "/events", {
    cookie: auth.cookie,
    signal: controller.signal,
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/event-stream/);
  assert.equal(response.headers.get("x-accel-buffering"), "no");
  assert.match(response.headers.get("cache-control"), /no-store/);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = decoder.decode((await reader.read()).value);
  const stream = {
    close: () => controller.abort(),
    async next(name = "change") {
      const timeout = setTimeout(() => controller.abort(), 3000);
      try {
        while (true) {
          let end;
          while ((end = buffer.indexOf("\n\n")) !== -1) {
            const frame = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            if (frame.includes(`event: ${name}\n`)) {
              assert.equal(frame.split("\ndata: ")[1], "{}");
              return frame;
            }
          }
          const chunk = await reader.read();
          assert.equal(chunk.done, false, "Stream ended before the expected event");
          buffer += decoder.decode(chunk.value, { stream: true });
        }
      } finally {
        clearTimeout(timeout);
      }
    },
  };
  streams.push(stream);
  return stream;
}

describe("Live project updates", { concurrency: false }, () => {
  beforeEach(async () => {
    fixture = await startTeamFixture();
    owner = await fixture.login(ownerId);
    member = await fixture.login(memberId);
    outsider = await fixture.login(outsiderId);
    assert.equal((await post(path + "/invite", owner)).status, 303);
    const html = await (await fixture.request(path + "/members", { cookie: owner.cookie })).text();
    const invite = html.match(/data-invite-path="([^\"]+)"/)[1];
    assert.equal((await post(invite, member)).status, 303);
  });
  afterEach(async () => {
    streams.splice(0).forEach((stream) => stream.close());
    if (fixture) await fixture.close();
  });

  it("requires a current session and project membership for both live endpoints", async () => {
    for (const suffix of ["/live", "/events"]) {
      assert.equal((await fixture.request(path + suffix)).status, 401);
      assert.equal((await fixture.request(path + suffix, { cookie: outsider.cookie })).status, 404);
      assert.equal(
        (await fixture.request("/project/invalid" + suffix, { cookie: owner.cookie })).status,
        404,
      );
    }
    assert.equal((await snapshot(owner, "&week=wrong")).status, 400);
    assert.equal((await snapshot(owner, "&task=invalid")).status, 400);
  });

  it("notifies both members after committed task changes and returns shared progress and escaped records", async () => {
    const a = await connect(owner),
      b = await connect(member);
    const waiting = [a.next(), b.next()];
    const task = await createTask();
    await Promise.all(waiting);
    attachCompletionEvidence(task);
    const updated = [a.next(), b.next()];
    assert.equal(
      (
        await post(`/task/${task._id}?_method=PUT`, member, {
          status: "done",
          memo: "<script>bad()</script>",
          version: "0",
        })
      ).status,
      303,
    );
    await Promise.all(updated);
    for (const auth of [owner, member]) {
      const state = await (await snapshot(auth, "&task=" + task._id)).json();
      assert.equal(state.percent, 100);
      assert.equal(state.completed, 1);
      assert.equal(state.total, 1);
      assert.match(state.progress, /aria-valuenow="100"/);
      assert.match(state.taskList, /공동 작업/);
      assert.match(state.taskList, /테스트 참여자/);
      assert.match(state.taskDetails, /&lt;script&gt;bad\(\)&lt;\/script&gt;/);
      assert.ok(!JSON.stringify(state).includes("invite_hash"));
      assert.ok(!JSON.stringify(state).includes("discord_id"));
      assert.ok(!JSON.stringify(state).includes("<script>bad()"));
    }
    const deleting = b.next();
    assert.equal((await post(`/task/${task._id}?_method=DELETE`, owner)).status, 303);
    await deleting;
    const empty = await (await snapshot(member, "&task=" + task._id)).json();
    assert.equal(empty.task, null);
    assert.equal(empty.total, 0);
    assert.equal(empty.percent, 0);
  });

  it("shares scrum create, edit and delete while retaining week and author permissions in the fragments", async () => {
    const stream = await connect(owner);
    const created = stream.next();
    const record = await createScrum(member, "<b>기록</b>");
    await created;
    const recordPath = `${path}/scrum/${record._id}`;
    const mine = await (await snapshot(member, "&scrum=" + record._id)).json();
    const others = await (await snapshot(owner, "&scrum=" + record._id)).json();
    assert.match(mine.scrumList, /&lt;b&gt;기록&lt;\/b&gt;/);
    assert.match(mine.scrumList, new RegExp(`/scrum/${record._id}/edit`));
    assert.ok(!others.scrumList.includes(`/scrum/${record._id}/edit`));
    assert.equal(mine.scrum.version, 0);
    assert.equal(others.scrum, null);
    const edited = stream.next();
    assert.equal(
      (
        await post(recordPath, member, {
          _method: "PUT",
          version: "0",
          day: "2026-12-09",
          done: "수정한 공유 기록",
        })
      ).status,
      303,
    );
    await edited;
    assert.match((await (await snapshot(owner)).json()).scrumList, /수정한 공유 기록/);
    const anotherWeek = await (
      await fixture.request(path + "/live?week=2026-11-30", { cookie: owner.cookie })
    ).json();
    assert.equal(anotherWeek.scrumCount, 0);
    const deleted = stream.next();
    assert.equal((await post(recordPath, member, { _method: "DELETE" })).status, 303);
    await deleted;
    assert.equal((await (await snapshot(owner)).json()).scrumCount, 0);
  });

  it("does not publish failed writes or rolled-back project deletions", async () => {
    await createTask();
    await createScrum();
    const events = [];
    const stop = watchProject(projectId, () => events.push("change"));
    try {
      assert.equal(
        (await post(path + "/task", member, { title: "", deadline: "wrong" })).status,
        400,
      );
      fixture.state.failScrumDelete = true;
      assert.equal((await post(path, owner, { _method: "DELETE" })).status, 500);
      assert.equal(events.length, 0);
      assert.equal((await (await snapshot(member)).json()).total, 1);
    } finally {
      stop();
    }
  });

  it("closes a removed member's stream before sending further notifications", async () => {
    const memberStream = await connect(member),
      ownerStream = await connect(owner);
    const lost = memberStream.next("access-lost"),
      changed = ownerStream.next();
    assert.equal((await post(path + `/members/${memberId}/remove`, owner)).status, 303);
    await Promise.all([lost, changed]);
    assert.equal((await snapshot(member)).status, 404);
    assert.equal((await fixture.request(path + "/events", { cookie: member.cookie })).status, 404);
    assert.equal((await (await snapshot(owner)).json()).people.length, 1);
  });

  it("rechecks the saved session after logout and stops the old stream", async () => {
    const stream = await connect(member);
    assert.equal((await post("/logout", member)).status, 302);
    const lost = stream.next("access-lost");
    await createTask(owner);
    await lost;
    assert.equal((await snapshot(member)).status, 401);
  });

  it("ends existing streams when the project is deleted", async () => {
    const stream = await connect(member);
    const lost = stream.next("access-lost");
    assert.equal((await post(path, owner, { _method: "DELETE" })).status, 303);
    await lost;
    assert.equal((await snapshot(owner)).status, 404);
  });

  it("returns the latest saved state after a disconnected client reconnects", async () => {
    const original = await connect(member);
    original.close();
    await createTask(owner);
    await createScrum(owner);
    const reconnected = await connect(member);
    const state = await (await snapshot(member)).json();
    assert.equal(state.total, 1);
    assert.equal(state.scrumCount, 1);
    const changed = reconnected.next();
    await createTask(owner);
    await changed;
    assert.equal((await (await snapshot(member)).json()).total, 2);
  });

  it("never returns another project's task even when a member supplies its ID", async () => {
    const foreignId = new mongoose.Types.ObjectId();
    fixture.state.tasks.set(String(foreignId), {
      _id: foreignId,
      project_id: new mongoose.Types.ObjectId(),
      title: "다른 프로젝트의 비공개 작업",
      memo: "private record",
    });
    const state = await (await snapshot(member, "&task=" + foreignId)).json();
    assert.equal(state.task, null);
    assert.equal(state.taskDetails, "");
    assert.ok(!JSON.stringify(state).includes("private record"));
  });
});
