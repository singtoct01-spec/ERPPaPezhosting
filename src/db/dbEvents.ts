export interface DbNotification {
  id: string;
  type: 'error' | 'success' | 'warning';
  title: string;
  message: string;
  createdAt: number;
}

export interface LoadingSnapshot {
  pendingCount: number;
  activeLabel: string | null;
}

type LoadingListener = (snap: LoadingSnapshot) => void;
type NotificationListener = (notif: DbNotification) => void;

let pendingCount = 0;
const activeLabels: string[] = [];
const loadingListeners = new Set<LoadingListener>();
const notificationListeners = new Set<NotificationListener>();

function emitLoading() {
  const snap: LoadingSnapshot = {
    pendingCount,
    activeLabel: activeLabels.length > 0 ? activeLabels[activeLabels.length - 1] : null,
  };
  loadingListeners.forEach((fn) => fn(snap));
}

export function subscribeDbLoading(fn: LoadingListener): () => void {
  loadingListeners.add(fn);
  fn({
    pendingCount,
    activeLabel: activeLabels.length > 0 ? activeLabels[activeLabels.length - 1] : null,
  });
  return () => {
    loadingListeners.delete(fn);
  };
}

export function subscribeDbNotifications(fn: NotificationListener): () => void {
  notificationListeners.add(fn);
  return () => {
    notificationListeners.delete(fn);
  };
}

export function pushDbNotification(
  notif: Omit<DbNotification, 'id' | 'createdAt'>
): void {
  const item: DbNotification = {
    ...notif,
    id: `notif-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    createdAt: Date.now(),
  };
  notificationListeners.forEach((fn) => fn(item));
}

export function notifyDbError(title: string, err: unknown): void {
  const message =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err !== null && 'message' in err
        ? String((err as { message: unknown }).message)
        : String(err);
  pushDbNotification({
    type: 'error',
    title,
    message,
  });
}

export async function trackDbOperation<T>(
  label: string,
  fn: () => Promise<T>,
  errorTitle = 'การเชื่อมต่อฐานข้อมูล Supabase ขัดข้อง'
): Promise<T> {
  pendingCount++;
  activeLabels.push(label);
  emitLoading();
  try {
    return await fn();
  } catch (err) {
    notifyDbError(errorTitle, err);
    throw err;
  } finally {
    pendingCount = Math.max(0, pendingCount - 1);
    const idx = activeLabels.lastIndexOf(label);
    if (idx >= 0) activeLabels.splice(idx, 1);
    emitLoading();
  }
}
