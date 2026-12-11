const form = document.querySelector("[data-profile-editor]");
const preview = document.querySelector("[data-profile-card]");

if (form && preview) {
  const refreshPreview = () => {
    const name =
      form.elements.display_name.value.trim() || form.dataset.fallbackName;

    preview.querySelector("[data-profile-name]").textContent = name;
    preview.querySelector("[data-avatar-fallback]").textContent =
      Array.from(name)[0] || "?";

    const bio = preview.querySelector("[data-profile-bio]");
    const bioText = form.elements.bio.value.trim();
    bio.innerText = bioText;
    bio.hidden = !bioText;
    form.querySelector("[data-bio-count]").textContent =
      `${form.elements.bio.value.length} / 160`;

  };

  form.addEventListener("input", refreshPreview);
  form.addEventListener("change", refreshPreview);
  form.addEventListener("reset", () => setTimeout(refreshPreview));
  refreshPreview();
}
