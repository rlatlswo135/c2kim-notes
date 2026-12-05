import type { EditorView } from "@codemirror/view";
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { closeSlash, pickSlash, setSlashActive, slashOptionId, type SlashState } from "../editor/slash";
import { BlockIcon } from "./Icons";

interface Props {
  view: EditorView;
  slash: SlashState;
}

const GAP = 4;
const MAX_WIDTH = 280;
/** 편집 영역 좌우 끝에서 띄우는 여백. */
const EDGE = 8;
/** 메뉴를 띄울 최소 높이(안쪽 여백 4px 위아래 + 항목 한 줄 32px). */
const ROW_MIN = 4 * 2 + 32;

/**
 * 편집기 안의 슬래시 메뉴(design.md '슬래시 메뉴'). 창 기준(`position: fixed`)으로 `/` 글자 아래에 띄우고, 편집 영역(`.page`) 밖으로 나가지 않는다:
 * 아래에 자리가 없으면 커서 줄 위에 뜨고, 위아래 어디에도 다 들어가지 않으면 넓은 쪽에 그 높이만큼만 보인다(안에서 스크롤).
 * 한 번 정한 위아래는 그쪽에 들어가는 동안 지킨다(걸러서 낮아져도 뛰지 않게).
 * `/` 줄이 편집 영역 밖으로 스크롤되거나 메뉴를 놓을 자리가 없으면 메뉴를 닫는다(친 글자는 남는다): 보이지 않는 메뉴가 키를 받지 않게.
 * 포커스는 편집기에 남는다: 키는 편집기가 받고(editor/slash.ts), 메뉴를 눌러도 포커스가 옮겨 가지 않는다.
 * 뒤에 막을 깔지 않는다: 메뉴 밖을 누르면 메뉴만 닫히고 그 누름은 평소대로 간다.
 */
export function SlashMenu({ view, slash }: Props) {
  const menuRef = useRef<HTMLDivElement>(null);
  const up = useRef<boolean | null>(null);
  /** CSS의 최대 높이(이름표 한 줄 + 여덟 줄). 자리가 모자라면 그보다 낮게 보인다. */
  const cssMax = useRef(0);
  const [pos, setPos] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);
  const [, relayout] = useReducer((n: number) => n + 1, 0);

  // 편집 영역을 스크롤하면 `/`를 따라간다.
  useEffect(() => {
    const page = view.dom.closest(".page");
    page?.addEventListener("scroll", relayout, { passive: true });
    window.addEventListener("resize", relayout);
    return () => {
      page?.removeEventListener("scroll", relayout);
      window.removeEventListener("resize", relayout);
    };
  }, [view]);

  // 메뉴 밖(편집기 안이든 목록·너비 손잡이든)을 누르면 닫는다. 포커스를 옮기지 않는 누름도 있어 편집기의 blur만으로는 모자란다.
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (!(e.target instanceof Node) || !menuRef.current?.contains(e.target)) view.dispatch({ effects: closeSlash.of(null) });
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [view]);

  useLayoutEffect(() => {
    const menu = menuRef.current!;
    if (!cssMax.current) cssMax.current = parseFloat(getComputedStyle(menu).maxHeight) || Infinity;
    const area = (view.dom.closest(".page") ?? view.dom).getBoundingClientRect();
    const slashAt = view.coordsAtPos(slash.from, 1);
    const line = view.lineBlockAt(slash.from);
    const lineTop = view.documentTop + line.top;
    const lineBottom = view.documentTop + line.bottom;
    const width = Math.min(MAX_WIDTH, area.width - EDGE * 2);
    // 다 보일 때의 높이(테두리 포함, CSS 최대 높이까지).
    const natural = Math.min(menu.scrollHeight + menu.offsetHeight - menu.clientHeight, cssMax.current);
    const below = area.bottom - lineBottom - GAP;
    const above = lineTop - GAP - area.top;
    if (up.current === null || natural > (up.current ? above : below)) {
      up.current = natural > below && (natural <= above || above > below);
    }
    const maxHeight = Math.min(natural, up.current ? above : below);
    // 항목 한 줄도 들어가지 않으면(줄이 영역 밖이거나 위아래가 모두 막힘) 놓을 곳이 없다.
    const minHeight = menu.offsetHeight - menu.clientHeight + ROW_MIN;
    if (!slashAt || lineBottom <= area.top || lineTop >= area.bottom || maxHeight < minHeight || width <= 0) {
      view.dispatch({ effects: closeSlash.of(null) });
      return;
    }
    const top = up.current ? lineTop - GAP - maxHeight : lineBottom + GAP;
    const left = Math.max(area.left + EDGE, Math.min(slashAt.left, area.right - EDGE - width));
    if (pos?.top !== top || pos.left !== left || pos.width !== width || pos.maxHeight !== maxHeight) setPos({ top, left, width, maxHeight });
  });

  // 골라진 줄은 늘 메뉴 안에 보이게 한다(가장 가까운 끝에 맞춘다).
  useLayoutEffect(() => {
    const menu = menuRef.current!;
    const item = menu.querySelector<HTMLElement>(".slash-item.is-active");
    if (!item) return;
    if (item.offsetTop < menu.scrollTop) menu.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > menu.scrollTop + menu.clientHeight) {
      menu.scrollTop = item.offsetTop + item.offsetHeight - menu.clientHeight;
    }
  }, [slash.active, slash.items, pos?.maxHeight]);

  return (
    <div
      ref={menuRef}
      className="slash-menu"
      role="listbox"
      aria-label="넣기"
      style={pos ?? { visibility: "hidden" }}
      // 메뉴를 눌러도 편집기의 포커스와 커서가 그대로 있게 한다.
      onMouseDown={(e) => e.preventDefault()}
    >
      {slash.items.length === 0 && (
        <div className="slash-none" role="status">
          결과 없음
        </div>
      )}
      {slash.items.map((item, i) => {
        const hint = typeof item.hint === "function" ? item.hint() : item.hint;
        // 묶음 이름표는 걸린 항목이 있는 묶음에만 붙고, 둘째 묶음부터는 이름표 위에 선이 온다.
        const groupStart = i === 0 || slash.items[i - 1].group !== item.group;
        return [
          groupStart && i > 0 && <div key={`${item.group}/sep`} className="slash-sep" role="separator" />,
          groupStart && (
            <div key={`${item.group}/label`} className="slash-group" role="presentation">
              {item.group}
            </div>
          ),
          <div
            key={item.label}
            id={slashOptionId(i)}
            className={i === slash.active ? "slash-item is-active" : "slash-item"}
            role="option"
            aria-selected={i === slash.active}
            onMouseMove={() => {
              if (i !== slash.active) view.dispatch({ effects: setSlashActive.of(i) });
            }}
            onClick={() => {
              pickSlash(view, i);
              view.focus();
            }}
          >
            <BlockIcon name={item.icon} />
            <span className="label">{item.label}</span>
            <span className="slash-hint" aria-hidden="true">
              {hint}
            </span>
          </div>,
        ];
      })}
    </div>
  );
}
