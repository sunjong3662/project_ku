const form = document.getElementById("task-evidence-form");
const deadline = Date.parse(document.getElementById("taskDeadline").dateTime);
const error = document.getElementById("completion-error");
const { memo, photo, attachment } = form.elements;
const done = form.dataset.done === "true";
const photoPreview = document.getElementById("photo-preview");
const previewError = document.getElementById("photo-preview-error");
const savedPhotoUrl = photoPreview.getAttribute("src");
let selectedPhotoUrl;
let invalidField;

function updatePhotoPreview() {
  if (selectedPhotoUrl) URL.revokeObjectURL(selectedPhotoUrl);
  const file = photo.files[0];
  selectedPhotoUrl = file ? URL.createObjectURL(file) : null;

  const source = selectedPhotoUrl ?? savedPhotoUrl;
  previewError.hidden = true;
  photoPreview.hidden = !source;
  if (source) photoPreview.src = source;
  else photoPreview.removeAttribute("src");
}

function showPhotoPreviewError() {
  if (!photoPreview.hasAttribute("src")) return;
  photoPreview.hidden = true;
  previewError.hidden = false;
}

photo.addEventListener("change", updatePhotoPreview);
photoPreview.addEventListener("error", showPhotoPreviewError);

if (photo.files.length) {
  updatePhotoPreview();
} else if (photoPreview.complete && photoPreview.naturalWidth === 0) {
  showPhotoPreviewError();
}

function clearError() {
  invalidField?.removeAttribute("aria-invalid");
  invalidField = undefined;
  error.hidden = true;
  error.textContent = "";
}

function completionError() {
  const late = done
    ? form.dataset.completedLate === "true"
    : Date.now() > deadline;

  if (late && !memo.value.trim()) {
    return [memo, "마감 후 완료하려면 메모를 입력해주세요."];
  }

  if (photo.dataset.hasSavedPhoto !== "true" && !photo.files.length) {
    return [photo, "작업 스크린샷을 추가해주세요."];
  }

  const checkedCommit = form.querySelector(
    ':is([name="keptCommits"], [name="commits"]):checked:enabled',
  );

  const hasAttachment =
    attachment.dataset.hasSavedAttachment === "true" || attachment.files.length;

  if (!checkedCommit && !hasAttachment) {
    return [attachment, "커밋을 선택하거나 첨부 파일을 추가해주세요."];
  }

  return null;
}

form.addEventListener("input", clearError);
form.addEventListener("submit", (event) => {
  clearError();
  const action = event.submitter?.id;
  if (!done && action !== "complete-task") return;

  const problem = completionError();
  if (!problem) return;

  event.preventDefault();
  const [field, message] = problem;
  invalidField = field;
  field.setAttribute("aria-invalid", "true");
  error.textContent = message;
  error.hidden = false;
  field.focus();
});
