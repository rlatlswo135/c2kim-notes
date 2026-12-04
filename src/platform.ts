/** macOS면 ⌘, 그 밖에는 Ctrl을 단축키의 기준 키로 쓴다. */
export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

export function hasModKey(e: { metaKey: boolean; ctrlKey: boolean }): boolean {
  return isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

/** 단축키 표시: macOS `⌘N`, 그 밖에는 `Ctrl+N`. */
export function shortcutLabel(key: string): string {
  return isMac ? `⌘${key}` : `Ctrl+${key}`;
}

/** macOS 실제 앱은 앱 메뉴가 단축키(⌘, 등)를 받는다. 그때 화면은 같은 키를 다시 처리하지 않는다(열자마자 닫히지 않게). */
export const hasAppMenu = isMac && "__TAURI_INTERNALS__" in window;
