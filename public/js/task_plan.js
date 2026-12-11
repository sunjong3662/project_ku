export function setupTaskPlan(editor) {
  const draft = editor.querySelector("[data-draft]");
  const fieldName = draft.name;
  const extraFields = editor.querySelector("[data-extra-fields]");
  const add = editor.querySelector("[data-add]");
  const list = editor.querySelector("[data-titles]");
  const template = editor.querySelector("template");
  const status = editor.querySelector("[data-status]");
  const limit = Number(editor.dataset.limit);

  function appendTitle(title) {
    const item = template.content.firstElementChild.cloneNode(true);
    const value = item.querySelector("input");
    const remove = item.querySelector("[data-remove]");

    item.querySelector("[data-title]").textContent = title;
    value.name = fieldName;
    value.value = title;
    remove.setAttribute("aria-label", title + " 삭제");
    list.append(item);
  }

  function updateControls() {
    const count = list.childElementCount;
    list.hidden = count === 0;
    draft.required = count === 0;
    draft.disabled = count >= limit;

    const blankTitle = !count && draft.value && !draft.value.trim();
    draft.setCustomValidity(blankTitle ? "작업 제목을 입력해주세요." : "");
    add.disabled = draft.disabled || !draft.value.trim();

    const firstRemove = list.querySelector("[data-remove]");
    if (firstRemove) firstRemove.disabled = count === 1;
  }

  function addDraft() {
    const title = draft.value.trim();
    if (!title || draft.disabled) return;

    appendTitle(title);
    draft.value = "";
    updateControls();
    status.textContent =
      title + " 추가됨. 총 " + list.childElementCount + "개.";

    if (draft.disabled) {
      list.lastElementChild.querySelector("button").focus();
    } else {
      draft.focus();
    }
  }

  const initialInputs = [draft, ...extraFields.querySelectorAll("input")];
  for (const input of initialInputs) {
    if (input.value.trim()) appendTitle(input.value.trim());
  }

  extraFields.remove();
  draft.value = "";
  draft.removeAttribute("name");
  add.hidden = false;
  updateControls();

  add.addEventListener("click", addDraft);
  draft.addEventListener("input", updateControls);

  draft.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) {
      return;
    }

    event.preventDefault();
    addDraft();
  });

  list.addEventListener("click", (event) => {
    const button = event.target.closest("[data-remove]");
    if (!button || list.childElementCount <= 1) return;

    const item = button.closest("li");
    const nextItem = item.nextElementSibling ?? item.previousElementSibling;
    const title = item.querySelector("input").value;

    item.remove();
    updateControls();
    status.textContent =
      title + " 삭제됨. 총 " + list.childElementCount + "개.";

    (nextItem?.querySelector("button:enabled") ?? draft).focus();
  });

  draft.form.addEventListener("submit", () => {
    if (!draft.matches(":disabled")) addDraft();
  });

}

document.querySelectorAll("[data-task-plan]").forEach(setupTaskPlan);
