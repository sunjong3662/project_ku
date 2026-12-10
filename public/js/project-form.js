import { Combobox } from "/vendor/bootstrap/js/bootstrap.bundle.min.js";

const select = document.getElementById("git_repo");
const template = document.getElementById("repositoryCombobox");
const combobox = template.content.cloneNode(true);
const toggle = combobox.querySelector('[data-bs-toggle="combobox"]');
const menu = combobox.querySelector(".menu");
const search = menu.querySelector(".combobox-search");
const emptyMessage = combobox.querySelector(".combobox-no-results");

for (const option of select.options) {
  const item = document.createElement("button");
  item.type = "button";
  item.className = "menu-item text-wrap text-break";
  item.classList.toggle("selected", option.selected);
  item.dataset.bsValue = option.value;
  item.textContent = option.label;
  emptyMessage.before(item);
}

select.replaceWith(combobox);
Combobox.getOrCreateInstance(toggle);

// Keep keyboard focus below the sticky search box and inside the menu border.
menu.addEventListener("focusin", ({ target }) => {
  if (!target.matches(".menu-item:focus-visible")) return;

  const item = target.getBoundingClientRect();
  const padding = parseFloat(getComputedStyle(menu).paddingBlockEnd);
  const top = search.getBoundingClientRect().bottom + padding;
  const bottom = menu.getBoundingClientRect().top + menu.clientTop + menu.clientHeight - padding;

  if (item.top < top) menu.scrollTop += item.top - top;
  else if (item.bottom > bottom) menu.scrollTop += item.bottom - bottom;
});

document.querySelectorAll("[data-count-for]").forEach((counter) => {
  const field = document.getElementById(counter.dataset.countFor);
  if (!field) return;

  const updateCount = () => {
    counter.textContent = `${field.value.length}/${field.maxLength}`;
  };

  field.addEventListener("input", updateCount);
  updateCount();
});

document.getElementById("projectFormErrors")?.focus();

const fields = document.querySelector("[data-project-fields]");
if (fields) {
  const list = fields.querySelector("[data-custom-field-list]");
  const template = fields.querySelector("[data-custom-field-template]");
  const addButton = fields.querySelector("[data-add-custom-field]");
  const counter = fields.querySelector("[data-custom-field-count]");
  const limit = Number(fields.dataset.limit);
  let nextId = list.children.length;

  function updateBooleanText(row) {
    if (row.querySelector("[data-custom-type-input]").value !== "boolean") return;
    const visibility = row.querySelector("[data-custom-label-input]").value.trim() === "공개 여부";
    const labels = visibility ? ["공개", "비공개"] : ["참", "거짓"];
    const input = row.querySelector("[data-custom-value-input]");
    for (const option of input.options) {
      if (option.value === "true") option.textContent = labels[0];
      if (option.value === "false") option.textContent = labels[1];
    }
    row.querySelector("[data-custom-value-hint]").textContent = visibility
      ? "공개 또는 비공개를 선택해주세요."
      : "참 또는 거짓을 선택해주세요.";
  }

  function prepareValue(row) {
    const type = row.querySelector("[data-custom-type-input]").value;
    const previous = row.querySelector("[data-custom-value-input]");
    const value = previous.value;
    const input = document.createElement(type === "boolean" ? "select" : "input");
    input.className = "form-control";
    input.name = "custom_value";
    input.id = previous.id;
    input.dataset.customValueInput = "";
    input.setAttribute("aria-invalid", previous.getAttribute("aria-invalid") || "false");
    input.setAttribute("aria-describedby", previous.getAttribute("aria-describedby"));
    if (type === "boolean") {
      input.append(new Option("미입력", ""), new Option("참", "true"), new Option("거짓", "false"));
      if (!["", "true", "false"].includes(value))
        input.add(new Option("입력값 확인: " + value, value));
    } else {
      input.type = type === "date" ? "date" : "text";
      input.maxLength = previous.maxLength > 0 ? previous.maxLength : 300;
      if (type === "number") input.inputMode = "decimal";
    }
    input.value = value;
    // 날짜 입력이 잘못된 기존 값을 지우지 않도록 원문을 그대로 남깁니다.
    if (input.value !== value) {
      input.type = "text";
      input.value = value;
    }
    row.querySelector("[data-custom-value-control]").replaceChildren(input);
    row.querySelector("[data-custom-value-hint]").textContent =
      type === "number"
        ? "0, 음수, 소수를 입력할 수 있습니다."
        : type === "boolean"
          ? "참 또는 거짓을 선택해주세요."
          : type === "date"
            ? "날짜를 YYYY-MM-DD 형식으로 입력해주세요."
            : `${input.maxLength}자 이하로 입력해주세요.`;
    updateBooleanText(row);
  }

  function updateRows() {
    const rows = [...list.children];
    rows.forEach((row, index) => {
      row.querySelector("[data-custom-field-number]").textContent = index + 1;
      const removeButton = row.querySelector("[data-remove-custom-field]");
      removeButton.hidden = false;
      removeButton.setAttribute("aria-label", `항목 ${index + 1} 삭제`);
    });
    addButton.disabled = rows.length >= limit;
    counter.textContent = `${rows.length}/${limit}개`;
  }

  function addRow() {
    const row = template.content.firstElementChild.cloneNode(true);
    const index = nextId++;
    const heading = row.querySelector("[data-custom-field-heading]");
    heading.id = `customFieldHeading${index}`;
    row.setAttribute("aria-labelledby", heading.id);
    for (const name of ["label", "type", "value"]) {
      const input = row.querySelector(`[data-custom-${name}-input]`);
      input.id = `customField${name}${index}`;
      row.querySelector(`[data-custom-${name}-label]`).htmlFor = input.id;
    }
    const hint = row.querySelector("[data-custom-value-hint]");
    hint.id = `customFieldHint${index}`;
    row.querySelector("[data-custom-value-input]").setAttribute("aria-describedby", hint.id);
    list.append(row);
    prepareValue(row);
    updateRows();
    return row;
  }

  list.addEventListener("input", (event) => {
    if (event.target.matches("[data-custom-label-input]"))
      updateBooleanText(event.target.closest("[data-custom-field-row]"));
  });
  list.addEventListener("change", (event) => {
    if (event.target.matches("[data-custom-type-input]"))
      prepareValue(event.target.closest("[data-custom-field-row]"));
  });
  list.addEventListener("click", (event) => {
    const button = event.target.closest("[data-remove-custom-field]");
    if (!button) return;
    const row = button.closest("[data-custom-field-row]");
    const next = row.nextElementSibling || row.previousElementSibling;
    row.remove();
    const focusRow = next || addRow();
    updateRows();
    focusRow.querySelector("[data-custom-label-input]").focus();
  });
  addButton.addEventListener("click", () => {
    if (list.children.length < limit) addRow().querySelector("[data-custom-label-input]").focus();
  });
  [...list.children].forEach(prepareValue);
  addButton.hidden = false;
  updateRows();
}
