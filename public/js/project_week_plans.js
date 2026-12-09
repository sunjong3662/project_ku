import { setupTaskPlan } from "./task_plan.js";

const plans = document.querySelector("[data-project-weeks]");
const count = plans.querySelector("#totalWeeks");
const weeks = plans.querySelector("[data-weeks]");
const template = plans.querySelector("[data-week-template]");

function appendWeek(week) {
  const group = template.content.firstElementChild.cloneNode(true);
  const editor = group.querySelector("[data-task-plan]");
  const draft = editor.querySelector("[data-draft]");
  const fieldName = "weekPlan" + week;
  const helpId = fieldName + "Help";

  editor.querySelector("label").htmlFor = fieldName;
  editor.querySelector("[data-week-number]").textContent = week;
  editor.querySelector(".form-text").id = helpId;
  draft.id = fieldName;
  draft.name = fieldName;
  draft.setAttribute("aria-describedby", helpId);

  weeks.append(group);
  setupTaskPlan(editor);
}

function syncWeeks() {
  if (!count.validity.valid) return;
  const total = count.valueAsNumber;
  while (weeks.children.length < total) {
    appendWeek(weeks.children.length + 1);
  }

  Array.from(weeks.children).forEach((group, index) => {
    group.hidden = index >= total;
    group.disabled = group.hidden;
  });

}

count.addEventListener("input", syncWeeks);
syncWeeks();
plans.querySelector('[name="prepareWeeks"]').remove();
