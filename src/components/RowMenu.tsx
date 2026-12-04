import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

export interface MenuItem {
  label: string;
  shortcut?: string;
  /** 이 항목 앞에 구분선을 긋는다(화살표 이동에서는 건너뛴다). */
  separatorBefore?: boolean;
  /** 되돌릴 수 없는 동작(위험색). */
  danger?: boolean;
  run: () => void;
}

/**
 * 메뉴를 띄울 자리: 줄 바로 아래(줄 끝에 맞춤), 또는 목록 빈 곳의 포인터 높이(목록 왼쪽 안쪽 여백에 맞춤).
 * `listRect`는 목록 칸이다. 그 아래 끝까지 자리가 없으면 위로 연다.
 */
export type MenuAnchor = { kind: "row"; rect: DOMRect; listRect: DOMRect } | { kind: "point"; y: number; listRect: DOMRect };

interface Props {
  label: string;
  items: MenuItem[];
  anchor: MenuAnchor;
  /** 키보드로 열었으면 첫 항목에 포커스를 준다. 마우스로 열었으면 어느 항목에도 포커스 표시가 없다. */
  keyboard: boolean;
  /** 메뉴를 닫는다. `restoreFocus`면 메뉴를 연 줄로 포커스를 돌려준다. */
  onClose: (restoreFocus: boolean) => void;
}

const GAP = 4;
const MAX_WIDTH = 280;
/** 목록 칸의 좌우 안쪽 여백(`.tree`의 padding). */
const LIST_PAD = 8;

/**
 * 목록 줄의 메뉴. 창 기준(`position: fixed`)으로 띄워 목록의 스크롤 영역에 잘리지 않게 한다.
 * 메뉴 밖을 누르면 메뉴만 닫히고 그 클릭은 다른 일을 하지 않는다(뒤를 덮는 투명한 막이 받는다).
 */
export function RowMenu({ label, items, anchor, keyboard, onClose }: Props) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);

  useLayoutEffect(() => {
    const menu = menuRef.current!;
    const height = menu.offsetHeight;
    // 목록 칸 안에 띄운다: 아래 끝(상태 막대 위)을 넘으면 위로 연다.
    const bottomLimit = Math.min(window.innerHeight, anchor.listRect.bottom) - GAP;
    let top: number;
    let left: number;
    let width: number;
    if (anchor.kind === "row") {
      const { rect } = anchor;
      width = Math.min(rect.width, MAX_WIDTH);
      left = rect.right - width;
      top = rect.bottom + GAP;
      // 아래에 자리가 없으면 줄 위로 연다.
      if (top + height > bottomLimit) top = rect.top - GAP - height;
    } else {
      const { y, listRect } = anchor;
      width = Math.min(listRect.width - LIST_PAD * 2, MAX_WIDTH);
      left = listRect.left + LIST_PAD;
      top = y;
      if (top + height > bottomLimit) top = y - height;
    }
    setPos({ top: Math.max(GAP, top), left: Math.max(GAP, left), width });
    // 메뉴는 열 때 한 번 자리를 잡는다.
  }, []);

  // 자리를 잡아 보이게 된 뒤에 포커스를 준다(숨겨진 동안에는 포커스를 받지 못한다).
  useEffect(() => {
    if (!pos) return;
    const menu = menuRef.current!;
    const first = menu.querySelector<HTMLElement>('[role="menuitem"]');
    (keyboard ? first : menu)?.focus();
    // 열 때 한 번만 준다.
  }, [pos !== null]);

  function onKeyDown(e: KeyboardEvent) {
    const buttons = [...menuRef.current!.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const current = buttons.indexOf(document.activeElement as HTMLElement);
    const focusAt = (i: number) => buttons[(i + buttons.length) % buttons.length]?.focus();
    switch (e.key) {
      case "ArrowDown":
        focusAt(current + 1);
        break;
      case "ArrowUp":
        focusAt(current < 0 ? -1 : current - 1);
        break;
      case "Home":
        focusAt(0);
        break;
      case "End":
        focusAt(-1);
        break;
      case "Escape":
      case "Tab":
        onClose(true);
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  }

  return (
    <>
      <div
        className="menu-scrim"
        // 누르는 동안 포커스가 옮겨 가지 않게 하고, 클릭이 끝난 뒤 닫는다(먼저 닫으면 클릭이 아래 줄에 닿는다).
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => onClose(true)}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose(true);
        }}
      />
      <div
        ref={menuRef}
        className="menu"
        role="menu"
        aria-label={label}
        tabIndex={-1}
        style={pos ? { top: pos.top, left: pos.left, width: pos.width } : { visibility: "hidden" }}
        onKeyDown={onKeyDown}
        onContextMenu={(e) => e.preventDefault()}
      >
        {items.map((item) => [
          item.separatorBefore && <div key={`${item.label}/:sep`} className="menu-sep" role="separator" />,
          <button
            key={item.label}
            type="button"
            role="menuitem"
            tabIndex={-1}
            className={item.danger ? "menu-item menu-item--danger" : "menu-item"}
            onClick={() => {
              onClose(false);
              item.run();
            }}
          >
            <span>{item.label}</span>
            {item.shortcut && <kbd>{item.shortcut}</kbd>}
          </button>,
        ])}
      </div>
    </>
  );
}
