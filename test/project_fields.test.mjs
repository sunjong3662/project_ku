import assert from "node:assert/strict";
import { beforeEach, afterEach, describe, it } from "node:test";
import mongoose from "mongoose";
import Project from "../dist/models/project_model.js";
import {
  startTeamFixture,
  ownerId,
  memberId,
  outsiderId,
  projectId,
} from "./helpers/team_fixture.mjs";

let fixture, owner;
const projectPath = `/project/${projectId}`;
const savedProject = () => fixture.state.projects.get(projectId);
const savedFields = () => savedProject().custom_fields;
const field = (label, type, value) => ({
  label,
  type,
  value,
});

const requestJson = (url, values, auth = owner, method = "PUT") =>
  fixture.request(url, {
    cookie: auth.cookie,
    method,
    json: {
      _csrf: auth.csrf,
      title: "팀 협업 확인",
      ...(url === "/project" && method === "POST"
        ? {
            totalWeeks: "1",
            weekPlan1: "첫 주 계획",
          }
        : {}),
      ...values,
    },
  });

const update = (fields, auth = owner) =>
  requestJson(projectPath, { custom_fields: fields }, auth);

function formFields(fields, { title = "팀 협업 확인", description = "" } = {}) {
  const form = new URLSearchParams({
    _csrf: owner.csrf,
    title,
    description,
    custom_fields_present: "1",
  });

  for (const row of fields) {
    form.append("custom_label", row.label);
    form.append("custom_type", row.type);
    form.append("custom_value", row.value);
  }

  return form;
}

function editRows(html) {
  const rows = new Map();
  for (const row of html.split("data-custom-field-row").slice(1)) {
    const label = row.match(/name="custom_label"[^>]*\bvalue="([^"]+)"/)?.[1];
    if (label) rows.set(label, row);
  }

  return rows;
}

async function joinMember() {
  const member = await fixture.login(memberId);

  assert.equal(
    (
      await fixture.request(projectPath + "/invite", {
        cookie: owner.cookie,
        method: "POST",
        form: { _csrf: owner.csrf },
      })
    ).status,
    303,
  );

  const html = await (
    await fixture.request(projectPath + "/members", { cookie: owner.cookie })
  ).text();

  const invite = html.match(/data-invite-path="([^"]+)"/)[1];

  assert.equal(
    (
      await fixture.request(invite, {
        cookie: member.cookie,
        method: "POST",
        form: { _csrf: member.csrf },
      })
    ).status,
    303,
  );

  return member;
}

describe("Typed project fields", { concurrency: false }, () => {
  beforeEach(async () => {
    fixture = await startTeamFixture();
    owner = await fixture.login(ownerId);
  });

  afterEach(async () => {
    if (fixture) await fixture.close();
  });

  it(
    "creates string, number, boolean and calendar fields without losing " +
      "zero or false",
    async () => {
      const response = await requestJson(
        "/project",
        {
          custom_fields: [
            field(" 과목명 ", "string", "고급 웹 프로그래밍"),
            field("예산", "number", 0),
            field("발표 완료", "boolean", false),
            field("발표일", "date", "2028-02-29"),
            field("일정 코드", "string", "2028-02-29"),
          ],
        },
        owner,
        "POST",
      );

      assert.equal(response.status, 303);

      const id = response.headers
        .get("location")
        .match(/\/project\/([a-f\d]{24})/)[1];

      const fields = fixture.state.projects.get(id).custom_fields;

      assert.deepEqual(fields, {
        과목명: "고급 웹 프로그래밍",
        예산: 0,
        "발표 완료": false,
        발표일: new Date("2028-02-29T00:00:00.000Z"),
        "일정 코드": "2028-02-29",
      });

      const edit = await (
        await fixture.request(`/project/${id}/edit`, { cookie: owner.cookie })
      ).text();

      const selectedTypes = {};
      const typeSelect = /name="custom_type"[^>]*>([\s\S]*?)<\/select>/;
      const selectedOption = /<option value="(\w+)"\s+selected/;
      for (const [label, row] of editRows(edit)) {
        const options = row.match(typeSelect)[1];
        selectedTypes[label] = options.match(selectedOption)[1];
      }

      assert.deepEqual(selectedTypes, {
        과목명: "string",
        예산: "number",
        "발표 완료": "boolean",
        발표일: "date",
        "일정 코드": "string",
      });
      assert.match(edit, /value="0"/);
      assert.ok(edit.includes("2028-02-29"));
      assert.ok(edit.includes("false"));
    },
  );

  it(
    "normalizes repeated form fields, changes types and removes selected " +
      "or all fields",
    async () => {
      const form = formFields([
        field("예산", "number", "-12.5"),
        field("완료", "boolean", "false"),
        field("발표일", "date", "2026-12-10"),
        field("과목", "string", "웹"),
      ]);

      assert.equal(
        (
          await fixture.request(projectPath + "?_method=PUT", {
            cookie: owner.cookie,
            method: "POST",
            form,
          })
        ).status,
        303,
      );

      assert.deepEqual(savedFields(), {
        예산: -12.5,
        완료: false,
        발표일: new Date("2026-12-10T00:00:00.000Z"),
        과목: "웹",
      });

      assert.equal(
        (
          await update([
            field("과목", "string", "웹"),
            field("예산", "string", "12.5"),
          ])
        ).status,
        303,
      );

      assert.deepEqual(savedFields(), {
        과목: "웹",
        예산: "12.5",
      });

      assert.equal(
        (
          await fixture.request(projectPath + "?_method=PUT", {
            cookie: owner.cookie,
            method: "POST",
            form: formFields([]),
          })
        ).status,
        303,
      );

      assert.deepEqual(savedFields(), {});
    },
  );

  it(
    "labels visibility booleans without changing their stored or " +
      "submitted values",
    async () => {
      for (const value of [false, true]) {
        assert.equal(
          (
            await update([
              field("공개 여부", "boolean", value),
              field("발표 완료", "boolean", value),
            ])
          ).status,
          303,
        );

        assert.deepEqual(savedFields(), {
          "공개 여부": value,
          "발표 완료": value,
        });

        const html = await (
          await fixture.request(projectPath, { cookie: owner.cookie })
        ).text();

        assert.match(
          html,
          new RegExp(
            `<dt>\\s*공개 여부\\s*</dt>\\s*<dd[^>]*>\\s*${value ? "공개" : "비공개"}\\s*</dd>`,
          ),
        );

        assert.match(
          html,
          new RegExp(
            `<dt>\\s*발표 완료\\s*</dt>\\s*<dd[^>]*>\\s*${value ? "참" : "거짓"}\\s*</dd>`,
          ),
        );

        const edit = await (
          await fixture.request(projectPath + "/edit", { cookie: owner.cookie })
        ).text();

        const rows = editRows(edit);

        assert.match(
          rows.get("공개 여부"),
          new RegExp(
            `<option\\s+value="${value}"[^>]*selected[^>]*>\\s*${value ? "공개" : "비공개"}\\s*</option>`,
          ),
        );

        assert.match(
          rows.get("발표 완료"),
          new RegExp(
            `<option\\s+value="${value}"[^>]*selected[^>]*>\\s*${value ? "참" : "거짓"}\\s*</option>`,
          ),
        );
      }
    },
  );

  it(
    "requires a value on each named field and skips untouched form rows",
    async () => {
      const invalid = [
        field("요약", "string", "  "),
        field("예산", "number", null),
        field("발표 완료", "boolean", undefined),
        field("발표일", "date", ""),
      ];

      for (const row of invalid) {
        assert.equal((await update([row])).status, 400);
      }

      const create = await requestJson(
        "/project",
        { custom_fields: [field("요약", "string", "")] },
        owner,
        "POST",
      );

      assert.equal(create.status, 400);
      const form = await fixture.request(projectPath + "?_method=PUT", {
        cookie: owner.cookie,
        method: "POST",
        form: formFields([field("요약", "string", "")]),
      });

      assert.equal(form.status, 400);
      assert.equal(fixture.state.writes.length, 0);

      const blank = await fixture.request(projectPath + "?_method=PUT", {
        cookie: owner.cookie,
        method: "POST",
        form: formFields([field("", "string", "")]),
      });

      assert.equal(blank.status, 303);
      assert.deepEqual(savedFields(), {});
    },
  );

  it(
    "preserves fields on legacy updates and opens records saved before " +
      "fields existed",
    async () => {
      const legacy = [
        field("과목", "string", "웹"),
        field("예산", "number", null),
      ];

      savedProject().custom_fields = structuredClone(legacy);
      const edit = await fixture.request(projectPath + "/edit", {
        cookie: owner.cookie,
      });

      assert.equal(edit.status, 200);
      assert.match(await edit.text(), /value="예산"/);

      assert.equal(
        (
          await requestJson(projectPath, { description: "기존 클라이언트의 수정" })
        ).status,
        303,
      );

      assert.deepEqual(savedFields(), legacy);
      assert.equal((await update(legacy)).status, 400);

      const repaired = [legacy[0], field("예산", "number", 0)];
      assert.equal((await update(repaired)).status, 303);
      assert.deepEqual(savedFields(), {
        과목: "웹",
        예산: 0,
      });

      delete savedProject().custom_fields;
      for (const url of [projectPath, projectPath + "/edit"]) {
        const response = await fixture.request(url, { cookie: owner.cookie });

        assert.equal(response.status, 200);
      }
    },
  );

  it(
    "rejects unsupported types, invalid values and nested input before writing",
    async () => {
      const invalid = [
        field("이름", "object", "x"),
        field("이름", "STRING", "x"),
        field("문자", "string", 42),
        field("문자", "string", {}),
        field("문자", "string", []),
        field("숫자", "number", false),
        field("숫자", "number", "not-a-number"),
        field("숫자", "number", "NaN"),
        field("숫자", "number", "Infinity"),
        field("숫자", "number", "1e309"),
        field("숫자", "number", "9007199254740992"),
        field("불리언", "boolean", "yes"),
        field("불리언", "boolean", 0),
        field("불리언", "boolean", "0"),
        field("날짜", "date", "2026-02-29"),
        field("날짜", "date", "2026-02-30"),
        field("날짜", "date", "2026-13-01"),
        field("날짜", "date", "2026-12-09T00:00:00Z"),
        field("날짜", "date", 0),
        field("이름", "string", { $ne: null }),
        field({ name: "제목" }, "string", "value"),
        field("이름", ["string"], "value"),
      ];

      for (const row of invalid) {
        const writes = fixture.state.writes.length;
        const response = await update([row]);

        assert.equal(
          response.status,
          400,
          `Rejected field: ${JSON.stringify(row)}`,
        );

        assert.equal(fixture.state.writes.length, writes);
      }
    },
  );

  it(
    "validates field count, label/value lengths and normalized duplicate " +
      "labels",
    async () => {
      const invalid = [
        Array.from({ length: 11 }, (_, index) =>
          field("필드" + index, "string", "값"),
        ),
        [field("가".repeat(41), "string", "값")],
        [field("설명", "string", "가".repeat(301))],
        [field("Budget", "number", 1), field(" budget ", "number", 2)],
        [field("", "string", "이름 없는 값")],
        ...["버전.1", "$예산", "prototype", "constructor", "__proto__"].map(
          (label) => [field(label, "string", "값")],
        ),
      ];

      for (const fields of invalid) {
        const writes = fixture.state.writes.length;

        assert.equal((await update(fields)).status, 400);
        assert.equal(fixture.state.writes.length, writes);
      }

      assert.equal(
        (
          await update(
            Array.from({ length: 10 }, (_, index) =>
              field("필드" + index, "string", "가".repeat(300)),
            ),
          )
        ).status,
        303,
      );

      assert.equal(Object.keys(savedFields()).length, 10);
    },
  );

  it(
    "rejects mixed request shapes, malformed arrays and unequal repeated " +
      "inputs",
    async () => {
      for (const values of [
        {
          custom_fields: {},
          custom_fields_present: "1",
        },
        {
          custom_fields: [field("과목", "string", "웹")],
          custom_label: "다른 입력",
        },
        { custom_fields: [null] },
        { custom_fields: [[field("과목", "string", "웹")]] },
        {
          custom_fields_present: "1",
          custom_label: ["과목", "예산"],
          custom_type: ["string"],
          custom_value: ["웹"],
        },
        {
          custom_fields_present: "1",
          custom_label: { name: "과목" },
          custom_type: "string",
          custom_value: "웹",
        },
      ]) {
        const writes = fixture.state.writes.length;

        assert.equal((await requestJson(projectPath, values)).status, 400);
        assert.equal(fixture.state.writes.length, writes);
      }
    },
  );

  it(
    "redisplays every row and selected type when one value is invalid",
    async () => {
      const response = await update([
        field("유지할문자", "string", "작성 중 메모"),
        field("잘못된예산", "number", "12oops"),
        field("영예산", "number", 0),
        field("완료안함", "boolean", false),
        field("발표일", "date", "2026-12-10"),
      ]);

      assert.equal(response.status, 400);

      const html = await response.text();
      for (const text of [
        "유지할문자",
        "작성 중 메모",
        "잘못된예산",
        "12oops",
        "영예산",
        "완료안함",
        "2026-12-10",
      ]) {
        assert.ok(html.includes(text), `Redisplay ${text}`);
      }

      assert.match(html, /value="number"[^>]*selected/);
      assert.match(html, /value="boolean"[^>]*selected/);
      assert.match(html, /value="0"/);
      assert.equal(fixture.state.writes.length, 0);
    },
  );

  it(
    "allows only owners to edit while members can read the fields",
    async () => {
      assert.equal(
        (await update([field("예산", "number", 50000)])).status,
        303,
      );

      const member = await joinMember();
      const outsider = await fixture.login(outsiderId);
      for (const auth of [owner, member]) {
        const response = await fixture.request(
          projectPath,
          { cookie: auth.cookie },
        );

        assert.equal(response.status, 200);
        assert.ok((await response.text()).includes("50000"));
      }

      for (const auth of [member, outsider]) {
        assert.equal(
          (await update([field("변경시도", "string", "거부")], auth)).status,
          404,
        );

        assert.equal(
          (
            await fixture.request(
              projectPath + "/edit",
              { cookie: auth.cookie },
            )
          ).status,
          404,
        );
      }

      assert.equal(
        (await fixture.request(projectPath, { cookie: outsider.cookie }))
          .status,
        404,
      );

      assert.equal(
        (
          await fixture.request(projectPath, {
            cookie: owner.cookie,
            method: "PUT",
            json: {
              title: "CSRF 없는 요청",
              custom_fields: [],
            },
          })
        ).status,
        403,
      );

      assert.deepEqual(savedFields(), { 예산: 50000 });
    },
  );

  it(
    "escapes text fields in project pages and excludes them from public " +
      "profiles",
    async () => {
      const label = "<img src=x onerror=bad()>";
      const value = "<script>bad()</script>";

      assert.equal(
        (
          await update([
            field(label, "string", value),
            field("공개금지필드", "string", "private-field-value"),
          ])
        ).status,
        303,
      );

      for (const url of [projectPath, projectPath + "/edit"]) {
        const html = await (
          await fixture.request(url, { cookie: owner.cookie })
        ).text();

        assert.ok(!html.includes(label));
        assert.ok(!html.includes(value));
        assert.ok(html.includes("&lt;img"));
        assert.ok(html.includes("&lt;script"));
      }

      const user = fixture.state.users.get(ownerId);
      user.featured_projects = [new mongoose.Types.ObjectId(projectId)];
      const response = await fixture.request(`/profile/${ownerId}`);

      assert.equal(response.status, 200);

      const publicHtml = await response.text();

      assert.ok(!publicHtml.includes("팀 협업 확인"));
      assert.ok(!publicHtml.includes("공개금지필드"));
      assert.ok(!publicHtml.includes("private-field-value"));
      assert.ok(!publicHtml.includes("&lt;script&gt;bad()"));
    },
  );

  it(
    "shows custom fields below the start date without storing their order",
    async () => {
      savedProject().total_weeks = 2;
      const member = await joinMember();
      const openDetails = async () => {
        const response = await fixture.request(
          projectPath,
          { cookie: member.cookie },
        );

        assert.equal(response.status, 200);
        const html = await response.text();
        const details = html.match(
          /<dl\b[^>]*aria-label="프로젝트 세부 정보"[^>]*>([\s\S]*?)<\/dl>/,
        );

        assert.ok(details);
        return details[1];
      };

      const labels = (details) =>
        Array.from(details.matchAll(/<dt>(.*?)<\/dt>/g), (match) => match[1]);

      const baseLabels = ["총 기간", "시작일"];
      assert.deepEqual(labels(await openDetails()), baseLabels);
      const fields = [
        field("비용", "number", 0),
        field("10", "string", "첫 항목"),
        field("2", "string", "다음 항목"),
        field("담당 팀", "string", "개발팀"),
      ];

      assert.equal((await update(fields)).status, 303);
      assert.equal(Object.hasOwn(savedProject(), "custom_field_order"), false);
      const details = await openDetails();
      const displayed = labels(details);
      assert.deepEqual(displayed.slice(0, baseLabels.length), baseLabels);
      const customLabels = displayed.slice(baseLabels.length);
      const expectedLabels = fields.map(({ label }) => label).sort();
      assert.deepEqual(customLabels.toSorted(), expectedLabels);
      assert.match(details, /<dt>비용<\/dt>\s*<dd[^>]*>\s*0\s*<\/dd>/);
      assert.match(
        details,
        /<dt>담당 팀<\/dt>\s*<dd[^>]*>\s*개발팀\s*<\/dd>/,
      );

      savedProject().custom_field_order = customLabels.toReversed();
      assert.deepEqual(labels(await openDetails()), displayed);

      const edit = await (
        await fixture.request(projectPath + "/edit", { cookie: owner.cookie })
      ).text();

      assert.deepEqual([...editRows(edit).keys()].sort(), expectedLabels);
      assert.equal((await update([])).status, 303);
      assert.deepEqual(labels(await openDetails()), baseLabels);
    },
  );

  it(
    "rejects malformed clear markers without changing existing fields",
    async () => {
      const original = [field("유지할 항목", "string", "기존 값")];

      assert.equal((await update(original)).status, 303);

      for (const marker of ["0", "", 0, false, null, ["1", "0"]]) {
        const writes = fixture.state.writes.length;
        const response = await requestJson(
          projectPath,
          { custom_fields_present: marker },
        );

        assert.equal(response.status, 400);
        assert.equal(fixture.state.writes.length, writes);
        assert.deepEqual(savedFields(), { "유지할 항목": "기존 값" });
      }

      assert.equal(
        (await requestJson(projectPath, { custom_fields_present: "1" })).status,
        303,
      );

      assert.deepEqual(savedFields(), {});
    },
  );

  it(
    "rejects nonzero numbers that underflow to zero while accepting " +
      "actual zero",
    async () => {
      assert.equal((await update([field("예산", "number", 12.5)])).status, 303);

      for (const value of ["1e-400", "-1e-400", "0.0001e-400"]) {
        const writes = fixture.state.writes.length;
        const response = await update([field("예산", "number", value)]);

        assert.equal(response.status, 400);
        assert.ok((await response.text()).includes(value));
        assert.equal(fixture.state.writes.length, writes);
        assert.equal(savedFields().예산, 12.5);
      }

      assert.equal(
        (await update([field("예산", "number", "0e-400")])).status,
        303,
      );

      assert.equal(savedFields().예산, 0);
    },
  );

  it(
    "accepts the configured maximum of Korean text through an encoded form",
    async () => {
      const fields = Array.from({ length: 10 }, (_, index) =>
        field(String(index) + "가".repeat(39), "string", "나".repeat(300)),
      );

      const form = formFields(fields, {
        title: "가".repeat(100),
        description: "다".repeat(2000),
      });

      assert.ok(Buffer.byteLength(form.toString()) > 16 * 1024);

      const response = await fixture.request(projectPath + "?_method=PUT", {
        cookie: owner.cookie,
        method: "POST",
        form,
      });

      assert.equal(response.status, 303);
      assert.equal(Object.keys(savedFields()).length, 10);
      assert.equal(savedFields()[fields[9].label], "나".repeat(300));
    },
  );

  it(
    "enforces stored value types and bounds through the Mongoose schema " +
      "as well",
    async () => {
      for (const customFields of [
        { 숫자: NaN },
        { 숫자: Infinity },
        { 숫자: Number.MAX_SAFE_INTEGER + 1 },
        { 숫자: null },
        { 불리언: undefined },
        { 날짜: new Date("invalid") },
        { 날짜: new Date("2026-12-09T09:00:00Z") },
        { 문자: {} },
        { 문자: "   " },
        { 값: [] },
        { "버전.1": "값" },
        {
          Budget: 1,
          budget: 2,
        },
      ]) {
        const document = new Project({
          owner_id: ownerId,
          title: "스키마 확인",
          custom_fields: customFields,
        });

        await assert.rejects(document.validate());
      }

      const document = new Project({
        owner_id: ownerId,
        title: "스키마 확인",
        custom_fields: {
          숫자: 0,
          불리언: false,
          문자: "false",
          날짜: new Date("2026-12-09T00:00:00.000Z"),
        },
      });

      await document.validate();

      assert.ok(document.custom_fields instanceof Map);
      assert.equal(document.custom_fields.get("숫자"), 0);
      assert.equal(document.custom_fields.get("불리언"), false);
      assert.equal(document.custom_fields.get("문자"), "false");
    },
  );
});
