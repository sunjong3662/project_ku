import { Dialog } from "/vendor/bootstrap/js/bootstrap.bundle.min.js";

const form = document.getElementById("task-evidence-form");
const deadline = Date.parse(document.getElementById("taskDeadline").dateTime);
const error = document.getElementById("completion-error");
const { memo, photo, attachment, removeAttachment, removePhoto } = form.elements;
const done = form.dataset.done === "true";
const memoDialog = document.getElementById("memo-confirmation");
const reopenDialog = document.getElementById("reopen-confirmation");
const photoPreview = document.getElementById("photo-preview");
const previewError = document.getElementById("photo-preview-error");
const savedPhotoUrl = photoPreview.getAttribute("src");
let selectedPhotoUrl;
let invalidField;

function updatePhotoPreview() {
  if (selectedPhotoUrl) URL.revokeObjectURL(selectedPhotoUrl);
  const file = photo.files[0];
  selectedPhotoUrl = file ? URL.createObjectURL(file) : null;

  const savedSource = removePhoto?.checked ? null : savedPhotoUrl;
  const source = selectedPhotoUrl ?? savedSource;
  previewError.hidden = true;
  photoPreview.hidden = !source;
  if (!source) {
    photoPreview.removeAttribute("src");
  } else if (photoPreview.getAttribute("src") !== source) {
    photoPreview.src = source;
  }

  if (!done) {
    const saveButton = document.getElementById("save-task");
    saveButton.textContent = removePhoto?.checked ? "변경 저장" : "완료 처리";
  }
}

function showPhotoPreviewError() {
  if (!photoPreview.hasAttribute("src")) return;
  photoPreview.hidden = true;
  previewError.hidden = false;
}

photoPreview.addEventListener("error", showPhotoPreviewError);

function clearError() {
  invalidField?.removeAttribute("aria-invalid");
  invalidField = undefined;
  error.hidden = true;
  error.textContent = "";
}

function setupFileRemoval(input, removalFlag, onChange) {
  const button = document.getElementById(`remove-${input.id}`);
  const label = button.textContent.trim();
  const savedFile = document.getElementById(`saved-${input.id}`);
  const notice = document.getElementById(`${input.id}-removal-notice`);

  function update() {
    const removing = removalFlag?.checked ?? false;
    button.disabled = !removalFlag && !input.files.length;
    button.textContent = removing ? "제거 취소" : label;
    if (savedFile) savedFile.hidden = removing;
    notice.hidden = !removing;
    onChange?.();
  }

  button.addEventListener("click", () => {
    if (input.files.length) input.value = "";
    else if (removalFlag) removalFlag.checked = !removalFlag.checked;

    update();
    clearError();
  });

  input.addEventListener("change", () => {
    if (input.files.length && removalFlag) removalFlag.checked = false;
    update();
  });

  if (removalFlag) removalFlag.closest("label").hidden = true;
  button.hidden = false;
  update();
}

setupFileRemoval(photo, removePhoto, updatePhotoPreview);
setupFileRemoval(attachment, removeAttachment);
if (photoPreview.complete && !photoPreview.naturalWidth) showPhotoPreviewError();

const confirmationDialog = memoDialog ?? reopenDialog;
confirmationDialog?.addEventListener("submit", (event) => {
  const method = event.submitter?.getAttribute("formmethod") ??
    event.target.method;

  if (method === "dialog") {
    event.preventDefault();
    Dialog.getOrCreateInstance(confirmationDialog).hide();
  }
});

if (memoDialog?.open) {
  memoDialog.close();
  const saveButton = document.getElementById("save-task");
  Dialog.getOrCreateInstance(memoDialog).show(saveButton);
}

function completionError(hasPhoto, hasSupportingEvidence) {
  const late = done
    ? form.dataset.completedLate === "true"
    : Date.now() > deadline;

  if (late && !memo.value.trim()) {
    return [memo, "마감 후 완료하려면 메모를 입력해주세요."];
  }

  if (!hasPhoto) {
    return [photo, "작업 스크린샷을 추가해주세요."];
  }

  if (!hasSupportingEvidence) {
    return [attachment, "커밋을 선택하거나 첨부 파일을 추가해주세요."];
  }

  return null;
}

form.addEventListener("input", clearError);
form.addEventListener("submit", (event) => {
  if (document.getElementById("task-actions").disabled) {
    event.preventDefault();
    return;
  }

  clearError();
  if (removePhoto?.checked && !photo.files.length) {
    if (done && event.submitter?.name !== "confirmReopen") {
      event.preventDefault();
      Dialog.getOrCreateInstance(reopenDialog).show(event.submitter);
    }

    return;
  }

  const hasPhoto = photo.files.length > 0 ||
    photo.dataset.hasSavedPhoto === "true";

  const hasAttachment = attachment.files.length > 0 ||
    (removeAttachment && !removeAttachment.checked);

  const checkedCommit = form.querySelector(
    ':is([name="keptCommits"], [name="commits"]):checked:enabled',
  );

  const hasSupportingEvidence = hasAttachment || checkedCommit;
  const hasSavedCommit = form.querySelector('[name="keptCommits"]');
  const memoOnly = !hasPhoto && !hasSupportingEvidence && !hasSavedCommit;
  if (memoDialog && memo.value.trim() && memoOnly) {
    event.preventDefault();
    const confirmation = memoDialog.querySelector("form");
    confirmation.elements.memo.value = memo.value;
    const removing = removeAttachment?.checked ?? false;
    confirmation.elements.removeAttachment.disabled = !removing;
    document.getElementById("memo-removal-notice").hidden = !removing;
    Dialog.getOrCreateInstance(memoDialog).show(event.submitter);
    return;
  }

  const problem = completionError(hasPhoto, hasSupportingEvidence);
  if (!problem) return;

  event.preventDefault();
  const [field, message] = problem;
  invalidField = field;
  field.setAttribute("aria-invalid", "true");
  error.textContent = message;
  error.hidden = false;
  field.focus();
});
