import { useCallback, useEffect, useState } from "react";
import { StatusBar } from "./components/StatusBar";
import { hasModKey, shortcutLabel } from "./platform";

export default function App() {
  // 앱을 열면 늘 펴진 상태로 시작하고, 접힘 여부는 기억하지 않는다(story.md).
  const [sideOpen, setSideOpen] = useState(true);
  const toggleSide = useCallback(() => setSideOpen((open) => !open), []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // 한글 입력 중에는 e.key가 ₩로 오므로 물리 키(e.code)도 본다.
      if (hasModKey(e) && !e.shiftKey && !e.altKey && (e.key === "\\" || e.code === "Backslash")) {
        e.preventDefault();
        toggleSide();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleSide]);

  return (
    <div className="app" data-side={sideOpen ? "open" : "closed"}>
      <h1 className="visually-hidden">C2Kim Notes</h1>
      <aside className="side">
        <div className="side-head">
          <button type="button" className="btn btn--primary btn--block">
            <span>새 노트</span>
            <kbd>{shortcutLabel("N")}</kbd>
          </button>
        </div>
        <nav className="tree" aria-label="노트 목록" />
      </aside>
      <main className="page">
        <div className="empty">
          <h2>노트를 선택하세요</h2>
          <p>목록에서 노트를 고르거나 새 노트를 만드세요.</p>
        </div>
      </main>
      <StatusBar sideOpen={sideOpen} onToggleSide={toggleSide} notePath={null} noteName={null} saveStatus={null} />
    </div>
  );
}
