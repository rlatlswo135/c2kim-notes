import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import type { TreeNode } from "../store";
import { createPortal } from "react-dom";
import { ChevronIcon, MoreIcon } from "./Icons";
import { NameTip, useNameTip } from "./NameTip";
import { RowMenu, type MenuAnchor, type MenuItem } from "./RowMenu";
import type { Drag, PurgeResult, TreeLoad } from "./Tree";
import { beginDrag, visibleRows, type Row } from "./treeRows";

interface Props {
  load: TreeLoad;
  open: boolean;
  onToggle: () => void;
  /** 펼친 휴지통의 높이(px). 목록이 가려진 줄까지 스크롤할 끝 여백에 쓴다. 접으면 null. */
  onHeight: (height: number | null) => void;
  /** 목록과 함께 쓰는 끌기 상태. */
  drag: Drag | null;
  setDrag: (drag: Drag | null) => void;
  /** 목록의 줄을 휴지통 위에 놓았다. */
  onDelete: (node: TreeNode) => Promise<boolean>;
  /** 맨 위 단계 항목의 메뉴 `영구 삭제`. */
  onPurge: (node: TreeNode) => Promise<PurgeResult>;
  /** 휴지통 줄의 메뉴 `휴지통 비우기`. */
  onEmpty: (count: number) => Promise<PurgeResult>;
}

/** 열린 메뉴: 휴지통 줄(`node` 없음) 또는 맨 위 단계 항목. */
interface OpenMenu {
  node: TreeNode | null;
  anchor: MenuAnchor;
  keyboard: boolean;
}

/** 휴지통 줄 자신의 포커스 자리. 휴지통 안 항목의 경로는 빈 문자열이 아니다. */
const HEAD = "";

/**
 * 목록 구역 맨 아래의 휴지통. 접히면 흐린 한 줄(`휴지통 (3)`), 펼치면 목록 위로 떠올라 지운 항목을 보인다(design.md).
 * 바깥을 누르거나 Esc를 눌러도 접히지 않는다: 떠 있는 동안 목록을 써서 되살려야 한다.
 * 휴지통 안의 노트는 열리지 않고 선택 표시도 없다. 키보드 탭 정지는 휴지통 줄과 그 안의 줄을 합쳐 하나다.
 */
export function Trash({ load, open, onToggle, onHeight, drag, setDrag, onDelete, onPurge, onEmpty }: Props) {
  const nodes = load.status === "ready" ? load.nodes : null;
  const count = nodes?.length ?? 0;
  /** 휴지통을 읽지 못했다: 개수 없이 흐린 줄, 펼쳐지지 않는다. */
  const disabled = load.status === "error";
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const rows = useMemo(() => (open && nodes ? visibleRows(nodes, expanded) : []), [open, nodes, expanded]);
  const [focused, setFocused] = useState(HEAD);
  const [scrolled, setScrolled] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const hintId = useId();
  const { tip, schedule: scheduleTip, hide: hideTip } = useNameTip();
  const [menu, setMenu] = useState<OpenMenu | null>(null);

  // 메뉴·끌기가 시작되면 전체 이름 표시는 사라진다.
  useEffect(hideTip, [hideTip, menu, drag]);

  // 접으면 안의 폴더 펼침과 스크롤 경계를 잊는다.
  useEffect(() => {
    if (open) return;
    setExpanded(new Set());
    setScrolled(false);
  }, [open]);

  useLayoutEffect(() => {
    if (!open) {
      onHeight(null);
      return;
    }
    // 안의 폴더를 펼치거나 개수·창 크기가 바뀌면 높이도 바뀐다.
    const section = sectionRef.current!;
    const observer = new ResizeObserver(() => onHeight(section.offsetHeight));
    observer.observe(section);
    onHeight(section.offsetHeight);
    return () => observer.disconnect();
  }, [open, onHeight]);

  const paths = [HEAD, ...rows.map((r) => r.node.path)];
  const tabStop = paths.includes(focused) ? focused : HEAD;

  function focusRow(path: string) {
    setFocused(path);
    const row =
      path === HEAD ? headRef.current : sectionRef.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`);
    row?.focus();
  }

  function setFolderExpanded(path: string, on: boolean) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (on) next.add(path);
      else next.delete(path);
      return next;
    });
  }

  /**
   * 메뉴를 연다: 지운 것이 있을 때의 휴지통 줄(`휴지통 비우기`)과 맨 위 단계 항목(`영구 삭제`)에만 있다.
   * 메뉴는 목록 칸 안에 띄우고 아래에 자리가 없으면(접힌 휴지통 줄) 위로 연다.
   */
  function openMenu(node: TreeNode | null, row: HTMLElement, keyboard: boolean) {
    if (node === null ? disabled || count === 0 : !nodes?.includes(node)) return;
    const listRect = sectionRef.current!.parentElement!.getBoundingClientRect();
    setMenu({ node, anchor: { kind: "row", rect: row.getBoundingClientRect(), listRect }, keyboard });
  }

  function closeMenu(restoreFocus: boolean) {
    const node = menu?.node;
    setMenu(null);
    if (restoreFocus) focusRow(node?.path ?? HEAD);
  }

  /**
   * 확인 창이 닫힌 뒤 포커스: 취소·실패면 메뉴를 열었던 줄, 영구 삭제했으면 휴지통 안의 다음 줄(없으면 앞 줄,
   * 그것도 없으면 휴지통 줄), 비웠으면 휴지통 줄. 다른 확인 창에 밀려 취소됐으면 옮기지 않는다.
   */
  function menuItems(node: TreeNode | null): MenuItem[] {
    if (!node) {
      return [
        {
          label: "휴지통 비우기",
          danger: true,
          run: () => void onEmpty(count).then((result) => result !== "superseded" && focusRow(HEAD)),
        },
      ];
    }
    return [
      {
        label: "영구 삭제",
        danger: true,
        run: async () => {
          const index = rows.findIndex((r) => r.node.path === node.path);
          let next = index + 1;
          while (next < rows.length && rows[next].depth > 0) next++;
          const target = rows[next] ?? rows[index - 1];
          const result = await onPurge(node);
          // 더 새 확인 창이 떠 있으면 포커스는 그 창의 것이다.
          if (result === "superseded") return;
          focusRow(result !== "done" ? node.path : (target?.node.path ?? HEAD));
        },
      },
    ];
  }

  /** 휴지통 줄(`row` 없음)이나 휴지통 안의 폴더를 펼치거나 접는다. */
  function toggle(row: Row | null) {
    if (!row) {
      if (!disabled) onToggle();
    } else if (row.node.kind === "folder") {
      setFolderExpanded(row.node.path, !expanded.has(row.node.path));
    }
  }

  /** `index`: 0은 휴지통 줄, 그 뒤는 `rows[index - 1]`. `Delete`·`⌘⌫`는 휴지통 안에서 아무 일도 하지 않는다. */
  function onKeyDown(e: KeyboardEvent, index: number) {
    const row = index > 0 ? rows[index - 1] : null;
    if ((e.key === "F10" && e.shiftKey) || e.key === "ContextMenu") {
      e.preventDefault();
      if (!row || row.depth === 0) openMenu(row?.node ?? null, e.currentTarget as HTMLElement, true);
      return;
    }
    const canOpen = row ? row.node.kind === "folder" : !disabled;
    const isOpen = row ? expanded.has(row.node.path) : open;
    switch (e.key) {
      case "ArrowDown":
        if (index + 1 < paths.length) focusRow(paths[index + 1]);
        break;
      case "ArrowUp":
        if (index > 0) focusRow(paths[index - 1]);
        break;
      case "Home":
        focusRow(HEAD);
        break;
      case "End":
        focusRow(paths[paths.length - 1]);
        break;
      case "ArrowRight":
        if (canOpen && !isOpen) toggle(row);
        else if (canOpen && rows[index] && (row ? rows[index].parent === row.node.path : true)) focusRow(paths[index + 1]);
        break;
      case "ArrowLeft":
        if (canOpen && isOpen) toggle(row);
        else if (row) focusRow(row.parent ?? HEAD);
        break;
      case "Enter":
      case " ":
        toggle(row);
        break;
      default:
        return;
    }
    e.preventDefault();
  }

  const hasMenu = !disabled && count > 0;
  const classes = ["trash"];
  if (open) classes.push("is-open");
  if (open && scrolled) classes.push("is-scrolled");
  // 목록의 줄을 휴지통 위에 올렸다: 휴지통 줄이 놓일 폴더 줄과 같은 모양이 된다(펼쳐져 있어도 줄만).
  if (drag?.toTrash) classes.push("is-drop");

  return (
    <section
      ref={sectionRef}
      className={classes.join(" ")}
      role="tree"
      aria-label="휴지통"
      aria-describedby={open && count > 0 ? hintId : undefined}
      onDragOver={(e) => {
        if (!drag) return;
        // 목록의 줄은 휴지통 어디에 놓아도 지운다. 휴지통 항목은 휴지통 위에 놓아도 아무 일이 없다.
        const toTrash = drag.from === "tree";
        if (toTrash) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
        } else {
          e.dataTransfer.dropEffect = "none";
        }
        // 떠 있는 휴지통은 목록 칸 안에 있어 목록이 끌기가 떠난 것을 모른다. 목록 쪽 놓일 곳을 여기서 지운다.
        if (drag.toTrash !== toTrash || drag.dir !== null) setDrag({ ...drag, dir: null, toTrash });
      }}
      onDragLeave={(e) => {
        const r = sectionRef.current!.getBoundingClientRect();
        const outside = e.clientX <= r.left || e.clientX >= r.right || e.clientY <= r.top || e.clientY >= r.bottom;
        if (drag?.toTrash && outside) setDrag({ ...drag, toTrash: false });
      }}
      onDrop={(e) => {
        e.preventDefault();
        if (drag?.toTrash) void onDelete(drag.node);
        setDrag(null);
      }}
    >
      <div
        ref={headRef}
        role="treeitem"
        className={menu && !menu.node ? "row row--folder row--trash is-menu" : "row row--folder row--trash"}
        tabIndex={tabStop === HEAD ? 0 : -1}
        aria-expanded={open}
        aria-disabled={disabled || undefined}
        aria-label={disabled ? "휴지통" : count > 0 ? `휴지통, 항목 ${count}개` : "휴지통, 비어 있음"}
        onClick={() => {
          setFocused(HEAD);
          toggle(null);
        }}
        onFocus={() => setFocused(HEAD)}
        onKeyDown={(e) => onKeyDown(e, 0)}
        // 지운 것이 없으면 메뉴가 없다. 브라우저 기본 메뉴도 띄우지 않는다.
        onContextMenu={(e) => {
          e.preventDefault();
          openMenu(null, e.currentTarget, false);
        }}
      >
        <ChevronIcon />
        <span className="name">
          휴지통{count > 0 && <span className="count"> ({count})</span>}
        </span>
        {hasMenu && <MoreButton label="휴지통" pressed={menu?.node === null} onOpen={(el, kb) => openMenu(null, el, kb)} />}
      </div>
      {open && (
        <div className="trash-body" role="group" onScroll={(e) => {
          hideTip();
          setScrolled(e.currentTarget.scrollTop > 0);
        }}>
          {count > 0 && (
            <p className="trash-hint" id={hintId}>
              목록으로 끌어 놓으면 되살아납니다
            </p>
          )}
          <ul role="none">
            {nodes && count === 0 && (
              <li role="none" className="row row--empty">
                비어 있음
              </li>
            )}
            {rows.flatMap((row, i) => {
              const { node, depth } = row;
              const isFolder = node.kind === "folder";
              const isOpen = isFolder && expanded.has(node.path);
              const classes = ["row", isFolder ? "row--folder" : "row--note"];
              // 맨 위 단계 아래의 노트는 보기만 한다(올림 바탕 없음). 맨 위 단계만 끌어서 되살린다.
              if (!isFolder && depth > 0) classes.push("row--view");
              if (drag?.from === "trash" && drag.node.path === node.path) classes.push("is-dragging");
              const menuHere = menu?.node?.path === node.path;
              if (menuHere) classes.push("is-menu");
              const item = (
                <li
                  key={node.path}
                  role="treeitem"
                  data-path={node.path}
                  className={classes.join(" ")}
                  style={{ "--d": depth } as CSSProperties}
                  tabIndex={node.path === tabStop ? 0 : -1}
                  aria-level={depth + 2}
                  aria-expanded={isFolder ? isOpen : undefined}
                  onClick={() => {
                    setFocused(node.path);
                    toggle(row);
                  }}
                  onFocus={(e) => {
                    setFocused(node.path);
                    if (e.currentTarget.matches(":focus-visible")) scheduleTip(e.currentTarget, node.name);
                  }}
                  onBlur={hideTip}
                  onMouseEnter={(e) => {
                    if (!drag) scheduleTip(e.currentTarget, node.name);
                  }}
                  onMouseLeave={hideTip}
                  onKeyDown={(e) => onKeyDown(e, i + 1)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (depth === 0) openMenu(node, e.currentTarget, false);
                  }}
                  draggable={depth === 0}
                  onDragStart={(e) => {
                    hideTip();
                    setDrag({ from: "trash", node, dir: null, toTrash: false });
                    beginDrag(e, node, sectionRef.current!);
                  }}
                  onDragEnd={() => setDrag(null)}
                >
                  {isFolder && <ChevronIcon />}
                  <span className="name">{node.name}</span>
                  {depth === 0 && <MoreButton label={node.name} pressed={menuHere} onOpen={(el, kb) => openMenu(node, el, kb)} />}
                </li>
              );
              if (isOpen && node.kind === "folder" && node.children.length === 0) {
                return [
                  item,
                  <li key={`${node.path}/:empty`} role="none" className="row row--empty" style={{ "--d": depth + 1 } as CSSProperties}>
                    비어 있음
                  </li>,
                ];
              }
              return [item];
            })}
          </ul>
        </div>
      )}
      {/* 펼친 휴지통은 쌓임 맥락(z-index)을 만들므로 메뉴·전체 이름은 목록 구역에 띄운다 */}
      {tip && createPortal(<NameTip {...tip} />, sectionRef.current!.closest(".side")!)}
      {menu &&
        createPortal(
          <RowMenu label={menu.node?.name ?? "휴지통"} items={menuItems(menu.node)} anchor={menu.anchor} keyboard={menu.keyboard} onClose={closeMenu} />,
          sectionRef.current!.closest(".side")!,
        )}
    </section>
  );
}

/** 줄 끝의 ⋯ 버튼. 줄의 클릭(펼치기)이 함께 일어나지 않게 한다. 키보드(Enter·Space)로 눌렀으면 첫 항목에 포커스. */
function MoreButton({ label, pressed, onOpen }: { label: string; pressed: boolean; onOpen: (row: HTMLElement, keyboard: boolean) => void }) {
  return (
    <button
      type="button"
      className="row-more"
      tabIndex={-1}
      aria-label={`${label} 더 보기`}
      aria-haspopup="menu"
      aria-expanded={pressed}
      onClick={(e) => {
        e.stopPropagation();
        onOpen(e.currentTarget.parentElement!, e.detail === 0);
      }}
    >
      <MoreIcon />
    </button>
  );
}
