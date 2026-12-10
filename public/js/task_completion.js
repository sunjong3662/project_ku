const status = document.getElementById("status");
const deadline = document.getElementById("taskDeadline");
const memo = document.getElementById("memo");
const photo = document.getElementById("photo");
const attachment = document.getElementById("attachment");
const requiredLabel = document.getElementById("memo-required");
const memoHelp = document.getElementById("memo-help");
const savedDeadline = Number(deadline.dataset.savedDeadline);

function needsMemo() {
  if (status.value !== "done") return false;
  if (status.dataset.wasDone === "true") {
    return status.dataset.completedLate === "true";
  }

  // datetime-local 입력값은 한국 시간이다.
  const enteredDeadline = Date.parse(deadline.value + "+09:00");
  return Date.now() > Math.min(savedDeadline, enteredDeadline);
}

function updateRequirements() {
  photo.required = status.value === "done" && photo.dataset.hasSavedPhoto !== "true";
  memo.required = needsMemo();
  requiredLabel.hidden = !memo.required;
  const blank = memo.required && !memo.value.trim();
  memo.setCustomValidity(blank ? memoHelp.textContent.trim() : "");
}

status.addEventListener("change", updateRequirements);
deadline.addEventListener("input", updateRequirements);
memo.addEventListener("input", updateRequirements);
memo.form.addEventListener("change", () => attachment.setCustomValidity(""));
memo.form.addEventListener("submit", (event) => {
  // 폼을 연 뒤에 마감이 지났을 수 있다.
  updateRequirements();
  const checkedCommit = memo.form.querySelector(
    ':is([name="keptCommits"], [name="commits"]):checked:enabled',
  );

  const missingEvidence =
    status.value === "done" &&
    !checkedCommit &&
    attachment.dataset.hasSavedAttachment !== "true" &&
    !attachment.files.length;

  attachment.setCustomValidity(
    missingEvidence ? "커밋을 선택하거나 첨부 파일을 추가해주세요." : "",
  );

  if (!memo.form.reportValidity()) event.preventDefault();
});

updateRequirements();
