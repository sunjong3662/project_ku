import { Combobox } from "/vendor/bootstrap/js/bootstrap.bundle.min.js";

const controls = new WeakMap();

export function removeCombobox(select) {
  const control = controls.get(select);
  if (!control) return;

  control.instance.dispose();
  control.container.remove();
  for (const label of control.labels) label.htmlFor = select.id;
  select.hidden = false;
  controls.delete(select);
}

export function enhanceCombobox(select) {
  const previous = controls.get(select);
  const restoreFocus = previous?.container.contains(document.activeElement);
  removeCombobox(select);

  const labels = Array.from(select.labels);
  const container = document.createElement("div");
  container.className = "position-relative min-w-0";
  container.innerHTML = `
    <button class="form-control combobox-toggle" type="button"
      data-bs-toggle="combobox" data-bs-placeholder="선택하세요"
      aria-haspopup="listbox" aria-expanded="false">
      <span class="combobox-value"></span>
      <svg class="combobox-caret" width="10" height="16" viewBox="0 0 10 16"
        fill="none" aria-hidden="true">
        <path d="m1 6 4 4 4-4" stroke="currentColor" stroke-width="1.5"
          stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    </button>
    <div class="menu w-100"></div>`;

  const toggle = container.querySelector(".combobox-toggle");
  const valueText = toggle.querySelector(".combobox-value");
  const menu = container.querySelector(".menu");
  toggle.id = select.id + "-combobox";
  toggle.disabled = select.disabled;
  valueText.id = select.id + "-selection";
  menu.id = select.id + "-options";

  for (const attr of ["form", "aria-invalid"]) {
    if (select.hasAttribute(attr)) {
      toggle.setAttribute(attr, select.getAttribute(attr));
    }
  }

  const helpId = select.getAttribute("aria-describedby");
  const description = [valueText.id, helpId].filter(Boolean).join(" ");
  toggle.setAttribute("aria-describedby", description);
  const labelText = labels.map(label => label.textContent.trim()).join(" ");
  menu.setAttribute("aria-label", labelText);

  for (const option of select.options) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "menu-item text-start text-wrap text-break";
    item.classList.toggle("selected", option.selected);
    item.disabled = option.disabled;
    item.dataset.bsValue = option.value;
    item.textContent = option.label;
    menu.append(item);
  }

  select.after(container);
  const instance = Combobox.getOrCreateInstance(toggle);
  controls.set(select, {
    instance,
    container,
    menu,
    labels,
  });

  for (const label of labels) label.htmlFor = toggle.id;
  select.hidden = true;
  if (restoreFocus) toggle.focus({ preventScroll: true });

  toggle.addEventListener("change.bs.combobox", event => {
    select.value = event.value;
    select.dispatchEvent(new Event("input", { bubbles: true }));
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });

}

export function syncCombobox(select) {
  const control = controls.get(select);
  if (!control) return;

  const selectedValue = select.selectedOptions[0]?.value;
  const [value] = control.instance.getValues();
  if (selectedValue === value) return;

  for (const item of control.menu.children) {
    item.classList.toggle("selected", item.dataset.bsValue === selectedValue);
  }
  control.instance.update();
}

document.querySelectorAll("select[data-combobox]").forEach(enhanceCombobox);
document.addEventListener("change", event => {
  if (controls.has(event.target)) syncCombobox(event.target);
});

document.addEventListener("reset", event => {
  setTimeout(() => {
    if (event.defaultPrevented) return;
    for (const field of event.target.elements) {
      if (controls.has(field)) syncCombobox(field);
    }
  });

});
