const input = document.querySelector("[data-invite-path]");
const button = document.querySelector("[data-copy-invite]");
const feedback = document.querySelector("[data-invite-feedback]");
const inviteTrigger = document.querySelector("[data-open-invite]");

if (inviteTrigger?.dataset.openOnLoad === "true") {
  document.addEventListener(
    "DOMContentLoaded",
    () => inviteTrigger.click(),
    { once: true },
  );

}

document.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;

  const cancel = event.target.closest("[data-close-confirmation]");
  if (!cancel) return;

  const confirmation = cancel.closest("details");
  if (confirmation) {
    confirmation.open = false;
    confirmation.querySelector("summary")?.focus();
  }
});

if (input && button && feedback) {
  input.value = new URL(input.dataset.invitePath, window.location.origin).href;
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(input.value);
      feedback.textContent = "초대 링크를 복사했습니다.";
    } catch {
      input.select();
      feedback.textContent = "링크를 선택했어요. 직접 복사해주세요.";
    }
  });

}
