import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { CloseIcon } from "../Icons";
import { SettingsPreview } from "./SettingsPreview";

export type SettingsGroup = "theme" | "text" | "screen";

const GROUPS: { id: SettingsGroup; label: string }[] = [
  { id: "theme", label: "테마" },
  { id: "text", label: "글" },
  { id: "screen", label: "화면" },
];

interface Props {
  group: SettingsGroup;
  onGroupChange: (group: SettingsGroup) => void;
  /** 창 맨 위(항목과 예시 글 위)에 걸치는 안내 줄. */
  banner?: ReactNode;
  /** 고른 묶음의 항목 칸. */
  children: ReactNode;
  onClose: () => void;
}

/**
 * 노트 화면 위에 뜨는 설정 창: 묶음 | 항목 | 예시 글. `.app` 안에 그려 테마 변수를 물려받는다(뒤의 노트 화면은 App이 `inert`로 막는다).
 * `Esc`는 안쪽에서 처리하지 않은 것만 창을 닫는다(테마 이름 입력 칸이 먼저 받는다). 열면 고른 묶음 줄에 포커스가 간다.
 */
export function SettingsDialog({ group, onGroupChange, banner, children, onClose }: Props) {
  const tabs = useRef(new Map<SettingsGroup, HTMLButtonElement>());
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    tabs.current.get(group)?.focus();
    // 열 때 한 번만 옮긴다(묶음을 바꿀 때는 그 줄이 이미 포커스를 갖고 있다).
  }, []);

  // 다른 묶음은 맨 위부터 보인다.
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0;
  }, [group]);

  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    e.preventDefault();
    onClose();
  }

  /** 묶음 줄은 세로 탭 목록: ↑↓로 옮기면 바로 그 묶음이 보인다. */
  function onTabKey(e: KeyboardEvent, at: number) {
    const step = { ArrowDown: 1, ArrowUp: -1, ArrowRight: 1, ArrowLeft: -1 }[e.key];
    const to = step === undefined ? { Home: 0, End: GROUPS.length - 1 }[e.key] : (at + step + GROUPS.length) % GROUPS.length;
    if (to === undefined) return;
    e.preventDefault();
    onGroupChange(GROUPS[to].id);
    tabs.current.get(GROUPS[to].id)?.focus();
  }

  return (
    <div className="modal-scrim">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="settings-title" onKeyDown={onKeyDown}>
        <nav className="modal-nav" aria-label="설정 묶음">
          <h2 className="modal-title" id="settings-title">
            설정
          </h2>
          <ul role="tablist" aria-orientation="vertical" aria-labelledby="settings-title">
            {GROUPS.map(({ id, label }, at) => (
              <li key={id} className="item" role="presentation">
                <button
                  type="button"
                  ref={(el) => {
                    if (el) tabs.current.set(id, el);
                    else tabs.current.delete(id);
                  }}
                  id={`settings-tab-${id}`}
                  className={id === group ? "row row--note is-selected" : "row row--note"}
                  role="tab"
                  aria-selected={id === group}
                  aria-controls="settings-panel"
                  tabIndex={id === group ? 0 : -1}
                  onClick={() => onGroupChange(id)}
                  onKeyDown={(e) => onTabKey(e, at)}
                >
                  <span className="name">{label}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <div className="modal-main">
          {banner}
          <div className="set-body" ref={body} id="settings-panel" role="tabpanel" aria-labelledby={`settings-tab-${group}`}>
            <div className="set-col">{children}</div>
          </div>
          <SettingsPreview />
        </div>
        <button type="button" className="btn btn--icon modal-close" aria-label="닫기" title="닫기 Esc" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>
    </div>
  );
}
