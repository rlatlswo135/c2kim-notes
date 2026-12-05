import { useEffect, useRef, useSyncExternalStore, type CSSProperties, type KeyboardEvent } from "react";
import type { OutlineStore } from "../editor/outline";
import { NameTip, useNameTip } from "./NameTip";

interface Props {
  outline: OutlineStore;
  /** 항목을 눌렀다: 그 헤딩 줄(`from`은 줄의 맨 앞)로 간다. */
  onGo: (from: number) => void;
  /** 설정 창이 열려 있는 동안 닿지 않는다. */
  inert: boolean;
}

/**
 * 편집 영역 옆의 목차 칸: 열린 노트의 헤딩이 수준만큼 들여 쓰여 보이고, 커서가 속한 헤딩이 지금 위치로 표시된다.
 * 칸 전체가 한 번의 탭 정지(처음 포커스는 지금 위치, 없으면 첫 줄)이고 ↑·↓로 움직이며 Enter로 이동한다.
 */
export function Toc({ outline, onGo, inert }: Props) {
  const state = useSyncExternalStore(outline.subscribe, outline.get);
  const listRef = useRef<HTMLUListElement>(null);
  const { tip, schedule, hide } = useNameTip();
  const now = state?.now ?? -1;

  // 지금 위치가 칸의 스크롤 밖이면 가장 가까운 쪽으로, 움직임 없이 보이는 자리로 옮긴다(칸만 스크롤한다).
  useEffect(() => {
    const list = listRef.current;
    const row = now >= 0 ? list?.children[now] : null;
    if (!list || !(row instanceof HTMLElement)) return;
    const top = row.offsetTop - list.offsetTop;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (top + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = top + row.offsetHeight - list.clientHeight;
  }, [now, state]);

  if (!state) {
    return (
      <aside className="toc" aria-label="목차" inert={inert}>
        <div className="toc-msg">
          <p>노트를 열면 목차가 보입니다</p>
        </div>
      </aside>
    );
  }
  if (state.headings.length === 0) {
    return (
      <aside className="toc" aria-label="목차" inert={inert}>
        <div className="toc-msg">
          <strong>헤딩이 없습니다</strong>
          <p>#으로 시작하는 줄이 여기에 모입니다.</p>
        </div>
      </aside>
    );
  }

  const tabStop = Math.max(0, now);

  function onKeyDown(e: KeyboardEvent<HTMLUListElement>) {
    const rows = [...(listRef.current?.children ?? [])] as HTMLElement[];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = rows[Math.min(rows.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)))];
      for (const r of rows) r.tabIndex = r === next ? 0 : -1;
      next.focus();
    } else if (e.key === "Enter") {
      e.preventDefault();
      rows[at].click();
    }
  }

  return (
    <aside className="toc" aria-label="목차" inert={inert}>
      <ul ref={listRef} className="toc-list" role="listbox" aria-label="헤딩" onKeyDown={onKeyDown} onScroll={hide}>
        {state.headings.map((h, i) => (
          <li
            key={i}
            className={["row", i === now ? "is-now" : "", h.text ? "" : "is-blank"].filter(Boolean).join(" ")}
            style={{ "--d": h.level - 1 } as CSSProperties}
            role="option"
            aria-selected={i === now}
            aria-current={i === now ? "location" : undefined}
            tabIndex={i === tabStop ? 0 : -1}
            onClick={() => onGo(h.from)}
            onPointerEnter={(e) => schedule(e.currentTarget, h.text || "제목 없음")}
            onPointerLeave={hide}
          >
            <span className="name">{h.text || "제목 없음"}</span>
          </li>
        ))}
      </ul>
      {tip && <NameTip {...tip} />}
    </aside>
  );
}
