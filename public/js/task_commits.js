const branch = document.getElementById("branch");

if (branch) {
  const branchForm = branch.form;
  const selected = document.getElementById("selected-branch");
  const loadButton = document.getElementById("load-commits");
  const loading = document.getElementById("loading");
  const error = document.getElementById("commit-error");
  const save = document.getElementById("save-task");
  let options = document.getElementById("commit-options");
  let pending;

  // Without JavaScript the same GET form loads the full edit page.
  loadButton.hidden = error.hidden;
  branch.addEventListener("change", () => branchForm.requestSubmit());
  branchForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    pending?.abort();
    const request = new AbortController();
    pending = request;
    const url = new URL(branchForm.action);
    url.searchParams.set("branch", branch.value);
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
      if (!next || next.dataset.branch !== branch.value) throw new Error();
      options.replaceWith(next);
      options = next;
      selected.value = branch.value;
      loadButton.hidden = true;
      history.replaceState(null, "", url);
    } catch {
      if (pending !== request) return;
      branch.value = selected.value;
      error.textContent = "커밋을 불러오지 못했습니다. 브랜치를 다시 선택해주세요.";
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
