const form = document.querySelector("[data-profile-editor]");
const preview = document.querySelector("[data-profile-card]");

if (form && preview) {
  const banner = preview.querySelector("[data-banner-colors]");
  const bannerColors = JSON.parse(banner.dataset.bannerColors);

  const refreshPreview = () => {
    const name = form.elements.display_name.value.trim() || form.dataset.fallbackName;
    preview.querySelector("[data-profile-name]").textContent = name;
    preview.querySelector("[data-avatar-fallback]").textContent = Array.from(name)[0] || "?";
    const bio = preview.querySelector("[data-profile-bio]");
    const bioText = form.elements.bio.value.trim();
    bio.innerText = bioText;
    bio.hidden = !bioText;
    document.querySelector("[data-bio-count]").textContent =
      `${form.elements.bio.value.length} / 160`;
    const tags = preview.querySelector("[data-profile-interests]");
    tags.replaceChildren();
    const interests = [
      ...new Set(
        form.elements.interests.value
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean),
      ),
    ];
    for (const value of interests.slice(0, 5)) {
      const tag = document.createElement("span");
      tag.className = "badge text-wrap text-break";
      tag.textContent = value;
      tags.append(tag);
    }
    tags.hidden = !interests.length;
    const selectedTheme = form.elements.profile_theme.value;
    const theme = Object.hasOwn(bannerColors, selectedTheme) ? selectedTheme : "green";
    banner.classList.replace(bannerColors[preview.dataset.theme], bannerColors[theme]);
    preview.dataset.theme = theme;
    const website = preview.querySelector("[data-profile-website]");
    website.hidden = true;
    website.removeAttribute("href");
    try {
      const url = new URL(form.elements.website.value.trim());
      if (url.protocol === "https:" && !url.username && !url.password) {
        website.href = url.href;
        website.textContent = `${url.hostname} ↗`;
        website.hidden = false;
      }
    } catch {
      /* 주소 입력 중에는 링크를 표시하지 않습니다. */
    }
  };
  form.addEventListener("input", refreshPreview);
  form.addEventListener("change", refreshPreview);
  refreshPreview();
}
