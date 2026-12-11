export const projectFieldTypes = {
  string: "문자열",
  number: "숫자",
  boolean: "참/거짓",
  date: "날짜",
};

export const projectFieldLimits = {
  count: 10,
  label: 40,
  value: 300,
};

export type ProjectFieldType = keyof typeof projectFieldTypes;
export type ProjectField = {
  label: string;
  type: ProjectFieldType;
  value: string | number | boolean | Date | null;
};

type FieldInput = {
  label: string;
  type: string;
  value: string;
};

function validDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const date = new Date(value + "T00:00:00Z");
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );

}

export function projectFieldInputs(
  fields: readonly ProjectField[] = [],
): FieldInput[] {
  return fields.map((field) => {
    let value = "";
    if (field.value instanceof Date) {
      value = field.value.toISOString().slice(0, 10);
    } else if (field.value !== null && field.value !== undefined) {
      value = String(field.value);
    }
    return {
      label: field.label,
      type: field.type,
      value,
    };

  });

}

// Mixed 값을 쓰더라도 이름·자료형·값의 조합은 저장 전에 검사합니다.
export function validProjectFieldValue(type: string, value: unknown) {
  if (!Object.hasOwn(projectFieldTypes, type)) return false;
  if (value === null) return true;
  if (type === "string")
    return (
      typeof value === "string" && value.length <= projectFieldLimits.value
    );

  if (type === "number")
    return (
      typeof value === "number" &&
      Number.isFinite(value) &&
      (!Number.isInteger(value) || Number.isSafeInteger(value))
    );

  if (type === "boolean") return typeof value === "boolean";
  return (
    value instanceof Date &&
    Number.isFinite(value.getTime()) &&
    /^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/.test(value.toISOString())
  );

}

export function readProjectFields(
  body: Record<string, unknown>,
  current: readonly ProjectField[] = [],
) {
  const hasForm = [
    "custom_fields_present",
    "custom_label",
    "custom_type",
    "custom_value",
  ].some((key) => Object.hasOwn(body, key));

  if (!hasForm && !Object.hasOwn(body, "custom_fields")) {
    return {
      values: projectFieldInputs(current),
      fields: [...current],
      error: "",
    };

  }
  let error = "";
  const fail = (message: string) => {
    error ||= message;
  };

  let rows: unknown[] = [];

  if (hasForm) {
    if (
      Object.hasOwn(body, "custom_fields_present") &&
      body.custom_fields_present !== "1"
    ) {
      fail(
        "추가 필드의 저장 요청을 확인해주세요. 화면을 다시 열고 저장해주세요.",
      );

    }
    if (Object.hasOwn(body, "custom_fields"))
      fail("추가 필드의 입력 형식을 확인해주세요.");

    const list = (value: unknown): unknown[] => {
      if (value === undefined) return [];
      if (Array.isArray(value)) return value;
      return [value];
    };

    const labels = list(body.custom_label);
    const types = list(body.custom_type);
    const values = list(body.custom_value);

    if (labels.length !== types.length || labels.length !== values.length) {
      fail("추가 필드의 이름·자료형·값을 한 행씩 입력해주세요.");
    }
    const rowCount = Math.max(labels.length, types.length, values.length);

    for (let i = 0; i < rowCount; i++) {
      rows.push({
        label: labels[i],
        type: types[i],
        value: values[i],
      });

    }
  } else if (Array.isArray(body.custom_fields)) rows = body.custom_fields;
  else fail("추가 필드는 목록 형식으로 보내주세요.");

  if (rows.length > projectFieldLimits.count)
    fail(
      `추가 필드는 최대 ${projectFieldLimits.count}개까지 등록할 수 있습니다.`,
    );

  const values: FieldInput[] = [],
    fields: ProjectField[] = [],
    labels = new Set<string>();

  for (const [index, row] of rows
    .slice(0, projectFieldLimits.count + 1)
    .entries()) {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      fail("추가 필드의 입력 형식을 확인해주세요.");
      continue;
    }
    const raw = row as Record<string, unknown>;
    const label = typeof raw.label === "string" ? raw.label.trim() : "";
    const type = typeof raw.type === "string" ? raw.type : "";
    const text = ["string", "number", "boolean"].includes(typeof raw.value)
      ? String(raw.value)
      : "";

    values.push({
      label,
      type,
      value: text,
    });

    if (
      typeof raw.label === "string" &&
      !label &&
      (raw.value === "" || raw.value === null || raw.value === undefined)
    )
      continue;

    if (
      typeof raw.label !== "string" ||
      !label ||
      label.length > projectFieldLimits.label
    ) {
      fail(
        `${index + 1}번째 필드 이름은 1자 이상 ${projectFieldLimits.label}자 이하로 입력해주세요.`,
      );

    }
    const key = label.toLocaleLowerCase("ko-KR");
    if (label && labels.has(key))
      fail("추가 필드 이름은 서로 다르게 입력해주세요.");

    labels.add(key);
    if (!Object.hasOwn(projectFieldTypes, type)) {
      fail(`${index + 1}번째 필드의 자료형을 선택해주세요.`);
      continue;
    }
    let value: ProjectField["value"] = null;
    if (raw.value !== null && raw.value !== undefined && raw.value !== "") {
      if (type === "string")
        value = typeof raw.value === "string" ? raw.value : null;

      if (type === "number") {
        if (typeof raw.value === "number") value = raw.value;
        else if (
          typeof raw.value === "string" &&
          /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw.value.trim())
        ) {
          value = Number(raw.value);
          if (value === 0 && /[1-9]/.test(raw.value.trim().split(/e/i)[0]!)) {
            fail(
              `${index + 1}번째 필드의 숫자가 표현 가능한 범위보다 작습니다.`,
            );

          }
        }
      }
      if (type === "boolean") {
        if (raw.value === true || raw.value === "true") value = true;
        if (raw.value === false || raw.value === "false") value = false;
      }
      if (type === "date" && validDay(raw.value))
        value = new Date(raw.value + "T00:00:00.000Z");

      if (value === null || !validProjectFieldValue(type, value)) {
        fail(`${index + 1}번째 필드 값을 선택한 자료형에 맞게 입력해주세요.`);
      }
    }
    fields.push({
      label,
      type: type as ProjectFieldType,
      value,
    });

  }
  return {
    values,
    fields,
    error,
  };

}
