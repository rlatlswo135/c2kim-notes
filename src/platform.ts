/** macOS면 ⌘, 그 밖에는 Ctrl을 단축키의 기준 키로 쓴다. */
export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

export function hasModKey(e: { metaKey: boolean; ctrlKey: boolean }): boolean {
  return isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

/** 단축키 표시: macOS `⌘N`, 그 밖에는 `Ctrl+N`. */
export function shortcutLabel(key: string): string {
  return isMac ? `⌘${key}` : `Ctrl+${key}`;
}
