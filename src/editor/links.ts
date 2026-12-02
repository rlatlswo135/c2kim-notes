import { EditorView } from "@codemirror/view";
import { hasModKey } from "../platform";
import { isBrowserMode } from "../store";

/** 웹 주소만 연다. 상대 경로·`file:` 같은 주소는 무시한다. */
const OPENABLE = /^(https?:|mailto:)/i;

async function openExternal(url: string) {
  if (isBrowserMode) {
    window.open(url, "_blank", "noopener");
    return;
  }
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl(url);
}

/** 링크 글자를 ⌘(Windows는 Ctrl)+클릭하면 기본 브라우저에서 연다. 그냥 클릭은 커서만 옮긴다. */
export const linkClick = EditorView.domEventHandlers({
  mousedown(event) {
    if (!hasModKey(event) || !(event.target instanceof Element)) return false;
    const url = event.target.closest<HTMLElement>(".cm-link")?.dataset.url;
    if (!url || !OPENABLE.test(url)) return false;
    event.preventDefault();
    void openExternal(url).catch(() => {});
    return true;
  },
});
