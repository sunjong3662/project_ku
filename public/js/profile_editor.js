const bio = document.getElementById("profileBio");
const counter = document.querySelector("[data-bio-count]");

function updateBioCount() {
  counter.textContent = `${bio.value.length} / ${bio.maxLength}`;
}

bio.addEventListener("input", updateBioCount);
bio.addEventListener("change", updateBioCount);
bio.form.addEventListener("reset", () => setTimeout(updateBioCount));
updateBioCount();
