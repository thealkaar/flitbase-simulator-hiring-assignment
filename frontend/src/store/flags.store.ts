import { create } from 'zustand';
import { config } from '../config';

interface FlagsState {
  bugs: string[];
  loaded: boolean;
  setBugs: (bugs: string[]) => void;
}

export const useFlagsStore = create<FlagsState>((set) => ({
  bugs: [],
  loaded: false,
  setBugs: (bugs) => set({ bugs, loaded: true }),
}));

export function bugOn(name: string): boolean {
  return useFlagsStore.getState().bugs.includes(name);
}

export async function refreshFlags(): Promise<void> {
  try {
    const res = await fetch(`${config.apiUrl}/api/product-flags`, { cache: 'no-store' });
    if (!res.ok) return;
    const json = (await res.json()) as { bugs?: unknown };
    const bugs = Array.isArray(json.bugs) ? json.bugs.map(String) : [];
    useFlagsStore.getState().setBugs(bugs);
  } catch {
    // The cockpit still works if the backend is unreachable; flags stay as they were.
  }
}

/** Poll the development switches so toggling a mutation in the control panel is picked up live. */
export function startFlagsPolling(intervalMs = 1500): () => void {
  void refreshFlags();
  const timer = setInterval(() => void refreshFlags(), intervalMs);
  const onFocus = () => void refreshFlags();
  if (typeof window !== 'undefined') window.addEventListener('focus', onFocus);
  return () => {
    clearInterval(timer);
    if (typeof window !== 'undefined') window.removeEventListener('focus', onFocus);
  };
}
