import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { CloseIcon } from "../Icons";
import { SettingsPreview } from "./SettingsPreview";

export type SettingsGroup = "theme" | "text" | "screen" | "github";

const GROUPS: { id: SettingsGroup; label: string }[] = [
  { id: "theme", label: "테마" },
  { id: "text", label: "글" },
  { id: "screen", label: "화면" },
  { id: "github", label: "GitHub" },
];

/** 미리 볼 글이 없는 묶음: 항목 칸 하나가 남는 너비를 쓴다. */
const ONE_PANE: ReadonlySet<SettingsGroup> = new Set(["github"]);

interface Props {
  group: SettingsGroup;
  onGroupChange: (group: SettingsGroup) => void;
  /** 창 맨 위(항목과 예시 글 위)에 걸치는 안내 줄. */
  banner?: ReactNode;
  /** 고른 묶음의 항목 칸. */
  children: ReactNode;
  onClose: () => void;
  /** 끝날 때까지 기다려야 하는 일이 진행 중이다(노트를 합치는 중): 창을 닫거나 다른 묶음으로 갈 수 없다. */
  busy?: boolean;
}

/**
 * 노트 화면 위에 뜨는 설정 창: 묶음 | 항목 | 예시 글. `.app` 안에 그려 테마 변수를 물려받는다(뒤의 노트 화면은 App이 `inert`로 막는다).
 * `Esc`는 안쪽에서 처리하지 않은 것만 창을 닫는다(테마 이름 입력 칸이 먼저 받는다). 열면 고른 묶음 줄에 포커스가 간다.
 * Tab은 창 안에서만 돈다. 포커스가 창 밖(문서 바탕)에 있어도 Tab은 창 안으로, `Esc`는 창을 닫는다(확인 창이 떠 있으면 그 창이 받는다).
 * `busy`인 동안에는 `Esc`·닫기 버튼·묶음 줄이 듣지 않는다.
 */
export function SettingsDialog({ group, onGroupChange, banner, children, onClose, busy = false }: Props) {
  const tabs = useRef(new Map<SettingsGroup, HTMLButtonElement>());
  const body = useRef<HTMLDivElement>(null);
  const modal = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => {
    // 묶음이 먼저 자기 안에 포커스를 두었으면(노트 폴더가 바뀐 뒤의 `GitHub` 제목) 그대로 둔다.
    if (!modal.current?.contains(document.activeElement)) tabs.current.get(group)?.focus();
    // 열 때 한 번만 옮긴다(묶음을 바꿀 때는 그 줄이 이미 포커스를 갖고 있다).
  }, []);

  // 다른 묶음은 맨 위부터 보인다.
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0;
  }, [group]);

  // 포커스가 창 밖으로 빠졌을 때(막을 누른 뒤 등)의 Tab·Esc. 확인 창(<dialog>)과 토스트 안의 키는 그쪽이 받는다.
  useEffect(() => {
    const onDocumentKey = (e: globalThis.KeyboardEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (e.defaultPrevented || !modal.current || modal.current.contains(target) || target?.closest("dialog, .toast")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        if (!busyRef.current) onCloseRef.current();
      } else if (e.key === "Tab") {
        const items = focusables(modal.current);
        e.preventDefault();
        (e.shiftKey ? items[items.length - 1] : items[0])?.focus();
      }
    };
    document.addEventListener("keydown", onDocumentKey);
    return () => document.removeEventListener("keydown", onDocumentKey);
  }, []);

  function onKeyDown(e: KeyboardEvent) {
    if (e.defaultPrevented) return;
    if (e.key === "Escape") {
      e.preventDefault();
      if (!busy) onClose();
    } else if (e.key === "Tab" && modal.current) {
      // 끝에서 Tab이면 처음으로, 처음에서 Shift+Tab이면 끝으로 돈다.
      const items = focusables(modal.current);
      const edge = e.shiftKey ? items[0] : items[items.length - 1];
      if (edge && document.activeElement === edge) {
        e.preventDefault();
        (e.shiftKey ? items[items.length - 1] : items[0]).focus();
      }
    }
  }

  /** 묶음 줄은 세로 탭 목록: ↑↓로 옮기면 바로 그 묶음이 보인다. */
  function onTabKey(e: KeyboardEvent, at: number) {
    const step = { ArrowDown: 1, ArrowUp: -1, ArrowRight: 1, ArrowLeft: -1 }[e.key];
    const to = step === undefined ? { Home: 0, End: GROUPS.length - 1 }[e.key] : (at + step + GROUPS.length) % GROUPS.length;
    if (to === undefined) return;
    e.preventDefault();
    if (busy) return;
    onGroupChange(GROUPS[to].id);
    tabs.current.get(GROUPS[to].id)?.focus();
  }

  return (
    <div
      className="modal-scrim"
      // 막을 눌러도 포커스가 창 밖(문서 바탕)으로 빠지지 않는다.
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) e.preventDefault();
      }}
    >
      <div
        ref={modal}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        aria-busy={busy || undefined}
        onKeyDown={onKeyDown}
      >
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
                  aria-disabled={busy || undefined}
                  onClick={() => {
                    if (!busy) onGroupChange(id);
                  }}
                  onKeyDown={(e) => onTabKey(e, at)}
                >
                  <span className="name">{label}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <div className={ONE_PANE.has(group) ? "modal-main modal-main--one" : "modal-main"}>
          {banner}
          <div className="set-body" ref={body} id="settings-panel" role="tabpanel" aria-labelledby={`settings-tab-${group}`}>
            <div className="set-col">{children}</div>
          </div>
          {!ONE_PANE.has(group) && <SettingsPreview />}
        </div>
        <button
          type="button"
          className="btn btn--icon modal-close"
          aria-label="닫기"
          title="닫기 Esc"
          disabled={busy}
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
    </div>
  );
}

/** 창 안에서 Tab으로 닿는 것들(보이는 것, 막히지 않은 것), 문서 순서. */
function focusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>("button, input, select, textarea, [tabindex]")].filter(
    (el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0,
  );
}
