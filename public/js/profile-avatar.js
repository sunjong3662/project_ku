document.querySelectorAll('[data-profile-avatar]').forEach((image) => {
    const fallback = image.nextElementSibling;
    const showFallback = () => {
        image.hidden = true;
        if (fallback) fallback.hidden = false;
    };

    image.addEventListener('error', showFallback, { once: true });
    if (image.complete && image.naturalWidth === 0) showFallback();
});
