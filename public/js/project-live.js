const live = document.querySelector('[data-project-live]');
if (live && 'EventSource' in window) {
    live.hidden = false;
    const projectPath = `/project/${live.dataset.projectLive}`;
    const snapshotUrl = new URL(`${projectPath}/live`, location.origin);
    for (const key of ['week', 'task', 'scrum']) {
        const value = live.dataset[`live${key[0].toUpperCase() + key.slice(1)}`];
        if (value) snapshotUrl.searchParams.set(key, value);
    }
    const status = live.querySelector('[data-live-status]');
    const summary = live.querySelector('[data-live-summary]');
    const warning = document.querySelector('[data-live-warning]');
    const lastHtml = new Map();
    const deferred = new Map();
    let source, retryTimer, controller, pendingPeople;
    let loading = false, requested = false, paused = false, accessLost = false;

    function showWarning(message, url) {
        warning.hidden = false;
        warning.querySelector('[data-live-warning-text]').textContent = message;
        warning.querySelector('[data-live-latest]').href = url;
    }

    function stopAccess() {
        accessLost = true;
        source?.close();
        clearTimeout(retryTimer);
        deferred.clear();
        status.textContent = '자동 갱신 중지';
        summary.textContent = '';
        showWarning('로그인 또는 프로젝트 참여 상태가 바뀌었습니다. 작성 중인 내용은 유지됩니다.', '/projects');
        document.querySelectorAll('[data-live-region]').forEach(region => region.replaceChildren());
        document.querySelectorAll('main button[type="submit"], [data-live-task-actions]').forEach(element => {
            if (element.matches('button')) element.disabled = true;
            else element.hidden = true;
        });
    }

    function replaceRegion(region, html) {
        if (lastHtml.get(region) === html) { deferred.delete(region); return; }
        // 열어둔 확인 메뉴와 포커스를 갱신 때문에 닫지 않습니다.
        if (region.contains(document.activeElement) || region.querySelector('details[open]')) {
            deferred.set(region, html);
            return;
        }
        region.innerHTML = html;
        lastHtml.set(region, html);
        deferred.delete(region);
    }

    function updatePeople(people) {
        const select = document.getElementById('taskAssignee');
        if (!select) return;
        if (document.activeElement === select) { pendingPeople = people; return; }
        const selected = select.value;
        const options = [new Option('미지정', ''), ...people.map(person =>
            new Option(person.name + (person.owner ? ' · 소유자' : ''), person.id))];
        if (selected && !people.some(person => person.id === selected)) {
            const old = new Option((select.selectedOptions[0]?.textContent || '이전 담당자') + ' (참여 종료)', selected);
            old.disabled = true;
            options.push(old);
        }
        const signature = options.map(option => `${option.value}:${option.textContent}`).join('\n');
        if (select.dataset.liveOptions !== signature) {
            select.replaceChildren(...options);
            select.value = selected;
            select.dataset.liveOptions = signature;
        }
        pendingPeople = null;
    }

    function applySnapshot(data) {
        for (const key of ['taskList', 'progress', 'scrumList', 'members', 'taskDetails', 'projectFields', 'weeklyTasks', 'taskGroups']) {
            const region = document.querySelector(`[data-live-region="${key}"]`);
            if (region && typeof data[key] === 'string') replaceRegion(region, data[key]);
        }
        document.querySelectorAll('[data-live-task-count]').forEach(count => { count.textContent = data.total; });
        summary.textContent = `${data.completed}/${data.total}개 완료 (${data.percent}%) · 이번 주 스크럼 ${data.scrumCount}개`;
        updatePeople(data.people);
        const title = document.querySelector('[data-live-task-title]');
        if (title && data.task) {
            title.textContent = data.task.title;
            title.classList.toggle('text-decoration-line-through', data.task.done);
        }
        if (live.dataset.liveTask && !data.task) {
            showWarning('이 작업이 삭제되었습니다. 작성 중인 내용은 유지됩니다.', projectPath + '/tasks');
            document.querySelectorAll('[data-live-task-actions], main button[type="submit"]').forEach(element => {
                if (element.matches('button')) element.disabled = true;
                else element.hidden = true;
            });
        } else if (live.dataset.liveEditing) {
            const current = live.dataset.liveEditing === 'task' ? data.task : data.scrum;
            if (!current || String(current.version) !== live.dataset.liveVersion) {
                showWarning(current ? '다른 창에서 이 기록을 수정했습니다. 입력한 내용은 유지되니 최신 기록을 먼저 확인해주세요.'
                    : '이 기록이 삭제되었습니다. 작성 중인 내용은 유지됩니다.',
                    live.dataset.liveTask ? `/task/${live.dataset.liveTask}` : projectPath + '/scrum');
                if (!current) document.querySelectorAll('main button[type="submit"]').forEach(button => { button.disabled = true; });
            }
        }
        status.textContent = source?.readyState === EventSource.OPEN ? '실시간 연결됨' : '연결 복구 중';
    }

    async function refresh() {
        requested = true;
        if (loading || paused || accessLost || document.hidden) return;
        loading = true;
        try {
            while (requested && !paused && !accessLost && !document.hidden) {
                requested = false;
                controller = new AbortController();
                const timeout = setTimeout(() => controller.abort(), 8000);
                let response;
                try { response = await fetch(snapshotUrl, { credentials: 'same-origin', cache: 'no-store',
                    headers: { Accept: 'application/json' }, signal: controller.signal }); }
                finally { clearTimeout(timeout); }
                if (paused || accessLost) break;
                if (response.redirected || [401, 403, 404].includes(response.status)) { stopAccess(); break; }
                if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw new Error('refresh');
                const data = await response.json();
                if (!paused && !accessLost) applySnapshot(data);
            }
        } catch {
            if (!paused && !accessLost) {
                status.textContent = '연결 복구 중 · 작성한 내용은 유지됩니다';
                clearTimeout(retryTimer);
                retryTimer = setTimeout(() => { void refresh(); }, 3000);
            }
        } finally { loading = false; }
    }

    function connect() {
        source = new EventSource(`${projectPath}/events`);
        source.onopen = () => { status.textContent = '실시간 연결됨'; void refresh(); };
        source.addEventListener('change', () => { void refresh(); });
        source.addEventListener('access-lost', stopAccess);
        source.onerror = () => { status.textContent = '연결 복구 중'; void refresh(); };
    }
    function applyDeferred() {
        if (accessLost || paused) return;
        for (const [region, html] of deferred) replaceRegion(region, html);
        if (pendingPeople) updatePeople(pendingPeople);
    }
    document.addEventListener('focusout', () => { setTimeout(applyDeferred, 0); });
    document.addEventListener('toggle', applyDeferred, true);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
    window.addEventListener('online', () => { void refresh(); });
    window.addEventListener('pagehide', () => {
        paused = true;
        source?.close();
        controller?.abort();
        clearTimeout(retryTimer);
    });
    window.addEventListener('pageshow', event => {
        if (event.persisted && !accessLost) { paused = false; connect(); void refresh(); }
    });
    connect();
}
