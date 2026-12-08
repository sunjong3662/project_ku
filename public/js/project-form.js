document.querySelectorAll('[data-count-for]').forEach((counter) => {
    const field = document.getElementById(counter.dataset.countFor);
    if (!field) return;

    const updateCount = () => {
        counter.textContent = `${field.value.length}/${field.maxLength}`;
    };
    field.addEventListener('input', updateCount);
    updateCount();
});

document.getElementById('projectFormErrors')?.focus();
