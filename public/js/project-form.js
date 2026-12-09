import { Combobox } from '/vendor/bootstrap/js/bootstrap.bundle.min.js';

const select = document.getElementById('git_repo');
const template = document.getElementById('repositoryCombobox');
const combobox = template.content.cloneNode(true);
const toggle = combobox.querySelector('[data-bs-toggle="combobox"]');
const menu = combobox.querySelector('.menu');
const search = menu.querySelector('.combobox-search');
const emptyMessage = combobox.querySelector('.combobox-no-results');

for (const option of select.options) {
  const item = document.createElement('button');
  item.type = 'button';
  item.className = 'menu-item text-wrap text-break';
  item.classList.toggle('selected', option.selected);
  item.dataset.bsValue = option.value;
  item.textContent = option.label;
  emptyMessage.before(item);
}

select.replaceWith(combobox);
Combobox.getOrCreateInstance(toggle);

// Keep keyboard focus below the sticky search box and inside the menu border.
menu.addEventListener('focusin', ({ target }) => {
  if (!target.matches('.menu-item:focus-visible')) return;

  const item = target.getBoundingClientRect();
  const padding = parseFloat(getComputedStyle(menu).paddingBlockEnd);
  const top = search.getBoundingClientRect().bottom + padding;
  const bottom = menu.getBoundingClientRect().top + menu.clientTop
    + menu.clientHeight - padding;

  if (item.top < top) menu.scrollTop += item.top - top;
  else if (item.bottom > bottom) menu.scrollTop += item.bottom - bottom;
});

document.querySelectorAll('[data-count-for]').forEach((counter) => {
  const field = document.getElementById(counter.dataset.countFor);
  if (!field) return;

  const updateCount = () => {
    counter.textContent = `${field.value.length}/${field.maxLength}`;
  };

  field.addEventListener('input', updateCount);
  updateCount();
});

document.getElementById('projectFormErrors')?.focus();
