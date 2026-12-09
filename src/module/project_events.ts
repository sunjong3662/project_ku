// 현재 앱 프로세스에서 저장을 마친 프로젝트의 화면에 변경을 알립니다.
const listeners = new Map<string, Set<() => void>>();

export function watchProject(projectId: string, listener: () => void) {
  const group = listeners.get(projectId) || new Set<() => void>();
  group.add(listener);
  listeners.set(projectId, group);
  return () => {
    group.delete(listener);
    if (!group.size) listeners.delete(projectId);
  };
}

export function notifyProject(projectId: unknown) {
  for (const listener of listeners.get(String(projectId)) || []) listener();
}
