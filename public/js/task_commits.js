const branch = document.getElementById("branch");

if (branch) {
  const branchForm = branch.form;
  const range = document.getElementById("commit-range");
  const selected = document.getElementById("selected-branch");
  const selectedRange = document.getElementById("selected-range");
  const loadButton = document.getElementById("load-commits");
  const loading = document.getElementById("loading");
  const error = document.getElementById("commit-error");
  const save = document.getElementById("save-task");
  let options = document.getElementById("commit-options");
  let pending;

  save.form.addEventListener("click", (event) => {
    const more = event.target.closest("summary")?.parentElement;
    if (!more?.matches("details[data-more-commits]")) return;
    event.preventDefault();

    const remaining = more.querySelector("ul");
    const first = remaining.firstElementChild;
    options.querySelector("#commits").append(...remaining.children);
    more.remove();

    const focusTarget = first.querySelector("input:enabled") ?? first;
    focusTarget.focus({ preventScroll: true });
  });

  // Without JavaScript the same GET form loads the full edit page.
  loadButton.hidden = error.hidden;
  branch.addEventListener("change", () => branchForm.requestSubmit());
  range.addEventListener("change", () => branchForm.requestSubmit());
  branchForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    pending?.abort();
    const request = new AbortController();
    pending = request;
    const url = new URL(branchForm.action);
    url.search = new URLSearchParams(new FormData(branchForm));
    options.hidden = true;
    error.hidden = true;
    save.disabled = true;
    loading.classList.replace("d-none", "d-flex");

    try {
      const response = await fetch(url, {
        headers: { "X-Requested-With": "XMLHttpRequest" },
        signal: request.signal,
      });
      if (!response.ok || response.redirected) throw new Error();
      const html = new DOMParser().parseFromString(await response.text(), "text/html");
      const next = html.getElementById("commit-options");
      if (pending !== request) return;
      if (
        !next ||
        next.dataset.branch !== url.searchParams.get("branch") ||
        next.dataset.range !== url.searchParams.get("commitRange")
      ) {
        throw new Error();
      }
      options.replaceWith(next);
      options = next;
      selected.value = next.dataset.branch;
      selectedRange.value = next.dataset.range;
      loadButton.hidden = true;
      history.replaceState(null, "", url);
    } catch {
      if (pending !== request) return;
      branch.value = selected.value;
      range.value = selectedRange.value;
      error.textContent = "커밋을 불러오지 못했습니다. 다시 조회해주세요.";
      error.hidden = false;
      loadButton.hidden = false;
    } finally {
      if (pending === request) {
        pending = undefined;
        options.hidden = false;
        loading.classList.replace("d-flex", "d-none");
        save.disabled = false;
      }
    }
  });

  save.form.addEventListener("submit", (event) => {
    if (pending) event.preventDefault();
  });
}
