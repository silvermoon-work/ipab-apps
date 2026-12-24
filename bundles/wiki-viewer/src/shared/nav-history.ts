export interface NavHistoryEntry {
  readonly path: string;
  readonly scrollTop: number;
  readonly fragment?: string;
}

export interface NavHistoryState {
  readonly entries: readonly NavHistoryEntry[];
  readonly index: number;
}

const MAX_HISTORY_ENTRIES = 100;

export function createNavHistory(initialPath: string): NavHistoryState {
  if (!initialPath) {
    return { entries: [], index: -1 };
  }
  return {
    entries: [{ path: initialPath, scrollTop: 0 }],
    index: 0,
  };
}

export function canGoBack(state: NavHistoryState): boolean {
  return state.index > 0;
}

export function canGoForward(state: NavHistoryState): boolean {
  return state.index >= 0 && state.index < state.entries.length - 1;
}

export function previousHistoryEntry(
  state: NavHistoryState,
): NavHistoryEntry | null {
  return state.index > 0 ? (state.entries[state.index - 1] ?? null) : null;
}

export function nextHistoryEntry(
  state: NavHistoryState,
): NavHistoryEntry | null {
  return state.index >= 0 && state.index < state.entries.length - 1
    ? (state.entries[state.index + 1] ?? null)
    : null;
}

export function pushNavHistory(
  state: NavHistoryState,
  next: {
    readonly path: string;
    readonly fragment?: string;
    readonly currentScrollTop: number;
  },
): NavHistoryState {
  if (!next.path) return state;

  if (state.index < 0 || state.entries.length === 0) {
    return {
      entries: [
        {
          path: next.path,
          scrollTop: 0,
          ...(next.fragment ? { fragment: next.fragment } : {}),
        },
      ],
      index: 0,
    };
  }

  const current = state.entries[state.index];
  if (
    current &&
    current.path === next.path &&
    (current.fragment ?? "") === (next.fragment ?? "")
  ) {
    return state;
  }

  const prefix = state.entries
    .slice(0, state.index + 1)
    .map((entry, idx) =>
      idx === state.index
        ? { ...entry, scrollTop: Math.max(0, next.currentScrollTop) }
        : entry,
    );

  prefix.push({
    path: next.path,
    scrollTop: 0,
    ...(next.fragment ? { fragment: next.fragment } : {}),
  });

  const overflow = Math.max(0, prefix.length - MAX_HISTORY_ENTRIES);
  const trimmed = overflow > 0 ? prefix.slice(overflow) : prefix;
  return {
    entries: trimmed,
    index: trimmed.length - 1,
  };
}

export function stepNavHistory(
  state: NavHistoryState,
  delta: -1 | 1,
  currentScrollTop: number,
): {
  readonly state: NavHistoryState;
  readonly entry: NavHistoryEntry | null;
} {
  const nextIndex = state.index + delta;
  if (nextIndex < 0 || nextIndex >= state.entries.length) {
    return { state, entry: null };
  }

  const updatedEntries = state.entries.map((entry, idx) =>
    idx === state.index
      ? { ...entry, scrollTop: Math.max(0, currentScrollTop) }
      : entry,
  );
  const entry = updatedEntries[nextIndex] ?? null;
  return {
    state: {
      entries: updatedEntries,
      index: nextIndex,
    },
    entry,
  };
}
