import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { hasModKey, isMac } from "../platform";
import type { TreeNode } from "../store";
import { compareNames, dropDir, restoreDir } from "../store/rules";
import { AlertIcon, ChevronIcon, MoreIcon } from "./Icons";
import { NameTip, useNameTip } from "./NameTip";
import { RENAME_ERROR_TEXT, RenameField, type RenameError, type RenameResult } from "./RenameField";
import { RowMenu, type MenuAnchor, type MenuItem } from "./RowMenu";
import { Trash } from "./Trash";
import { beginDrag, visibleRows, type Row } from "./treeRows";

export type TreeLoad = { status: "loading" } | { status: "error" } | { status: "ready"; nodes: TreeNode[] };

interface Props {
  load: TreeLoad;
  /** 휴지통의 항목(경로는 휴지통 기준). */
  trash: TreeLoad;
  expanded: ReadonlySet<string>;
  /** 선택 표시(폴더든 노트든 하나). */
  selected: string | null;
  /** 편집 영역에 열린 노트. */
  openNote: string | null;
  /** 클릭·Enter·Space: 폴더는 선택과 펼침/접힘, 노트는 열기. */
  onActivate: (node: TreeNode) => void;
  onSetExpanded: (path: string, expanded: boolean) => void;
  /** 이름 입력 칸으로 바뀐 줄. */
  renaming: string | null;
  /** F2. */
  onRenameStart: (node: TreeNode) => void;
  onRenameSubmit: (node: TreeNode, name: string) => Promise<RenameResult>;
  onRenameCancel: (node: TreeNode) => void;
  /**
   * 이 줄로 키보드 포커스를 옮긴다(`seq`가 바뀔 때마다). 이름을 바꾸거나 옮겨 경로가 바뀐 줄에 쓴다.
   * `scrollOnly`면 포커스는 그대로 두고 그 줄이 보이게(떠 있는 휴지통에 가려지지 않게) 스크롤만 한다.
   */
  focusRequest: { path: string; seq: number; scrollOnly?: boolean } | null;
  /** 메뉴의 `새 노트`·`새 폴더`: 폴더 줄이면 그 폴더, 빈 곳이면 최상위("")에 만든다. */
  onNewNote: (dir: string) => void;
  onNewFolder: (dir: string) => void;
  /** 목록의 빈 곳을 클릭했다. */
  onClearSelection: () => void;
  /** 끌어서 놓았다: `node`를 `dir`(최상위는 "")로 옮긴다. */
  onMove: (node: TreeNode, dir: string) => void;
  /** 휴지통으로 지운다. 지웠으면 true. */
  onDelete: (node: TreeNode) => Promise<boolean>;
  /** 휴지통의 맨 위 단계 항목을 목록으로 끌어 놓았다: `dir`(최상위는 "")로 되살린다. */
  onRestore: (node: TreeNode, dir: string) => void;
  /** 휴지통의 맨 위 단계 항목을 묻고 영구 삭제한다. */
  onPurge: (node: TreeNode) => Promise<PurgeResult>;
  /** 휴지통을 묻고 비운다(`count`: 확인 창에 보일 항목 수). */
  onEmptyTrash: (count: number) => Promise<PurgeResult>;
  /** 검색 중이면 노트 목록 자리에 대신 보이는 결과. 휴지통 줄은 그대로다. 목록의 펼침·선택은 그대로 남는다. */
  results?: ReactNode;
}

/** 영구 삭제·비우기의 결과: 확인 창에서 취소했다 / 다른 확인 창에 밀려 취소됐다 / 지웠다 / 지우지 못했다. */
export type PurgeResult = "cancel" | "superseded" | "done" | "failed";

/**
 * 끌고 있는 항목. `from`: 목록의 줄(옮기기·지우기)인지 휴지통의 맨 위 단계 항목(되살리기)인지.
 * `dir`: 지금 놓으면 들어갈 목록의 폴더(최상위는 "", 놓을 수 없으면 null). `toTrash`: 목록의 줄이 휴지통 위에 있다.
 */
export interface Drag {
  from: "tree" | "trash";
  node: TreeNode;
  dir: string | null;
  toTrash: boolean;
}

/** 목록과 휴지통이 함께 쓰는 끌기 상태. */
interface DragState {
  drag: Drag | null;
  setDrag: (drag: Drag | null) => void;
  /**
   * 끄는 동안 마지막 포인터 자리. 자리 표시 줄이 끼어들어 줄이 밀려도 포인터가 그대로면 놓일 폴더를 다시 정하지 않는다.
   * 목록이 스스로 스크롤되면 포인터 아래의 줄이 바뀌므로 비운다.
   */
  lastPointer: RefObject<{ x: number; y: number } | null>;
}

/** 끄는 동안 보이는 목록의 위·아래 가장자리 이 폭(px) 안에 포인터가 있으면 목록이 그쪽으로 스크롤된다. */
const AUTO_SCROLL_EDGE = 32;
/** 자동 스크롤의 프레임마다 움직이는 거리(px). */
const AUTO_SCROLL_STEP = 8;

/** 열린 메뉴: 줄(`node`) 또는 빈 곳(`node` 없음). */
interface OpenMenu {
  node: TreeNode | null;
  anchor: MenuAnchor;
  keyboard: boolean;
}


/** 읽는 데 이만큼 넘게 걸릴 때만 읽는 중 표시를 보인다. */
const LOADING_DELAY_MS = 200;

/**
 * 목록 구역의 목록 칸: 위에 노트 목록(남는 높이, 안에서 스크롤), 맨 아래에 휴지통 줄.
 * 펼친 휴지통은 목록 위로 떠오르고, 목록은 가려진 줄까지 스크롤할 수 있게 끝 여백을 휴지통 높이만큼 늘린다.
 */
export function Tree(props: Props) {
  const listsRef = useRef<HTMLDivElement>(null);
  const [trashOpenState, setTrashOpen] = useState(false);
  // 휴지통을 읽지 못하게 되면(펼쳐 둔 채 다시 읽다 실패한 경우 포함) 접는다: 빈 패널이 목록을 가린 채 남지 않는다.
  const trashError = props.trash.status === "error";
  const trashOpen = trashOpenState && !trashError;
  useEffect(() => {
    if (trashError) setTrashOpen(false);
  }, [trashError]);
  const [trashHeight, setTrashHeight] = useState<number | null>(null);
  /** 목록이 넘쳐 휴지통 줄 위에서 잘린다(접힌 휴지통 위에 경계선을 그린다). */
  const [clipped, setClipped] = useState(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const lastPointer = useRef<{ x: number; y: number } | null>(null);
  /** 끄는 중 자동 스크롤의 방향(위 -1, 아래 1, 멈춤 0)과 돌고 있는 프레임. */
  const autoScroll = useRef<{ dir: -1 | 0 | 1; frame: number | null }>({ dir: 0, frame: null });

  /** 자동 스크롤을 그 방향으로 돌리거나 멈춘다. 끝에 닿으면 저절로 멈춘다. */
  const setAutoScroll = useCallback((dir: -1 | 0 | 1) => {
    const state = autoScroll.current;
    state.dir = dir;
    if (dir === 0 || state.frame !== null) return;
    const step = () => {
      const nav = listsRef.current?.querySelector<HTMLElement>(".tree");
      const before = nav?.scrollTop;
      if (nav && state.dir !== 0) nav.scrollTop += AUTO_SCROLL_STEP * state.dir;
      if (!nav || state.dir === 0 || nav.scrollTop === before) {
        state.frame = null;
        return;
      }
      // 스크롤되는 동안에도 놓일 곳 강조와 자리 표시 줄은 포인터 아래의 줄을 따른다.
      lastPointer.current = null;
      state.frame = requestAnimationFrame(step);
    };
    state.frame = requestAnimationFrame(step);
  }, []);

  // 끌기가 시작되거나 끝나면(휴지통에서 시작한 것도) 지난 포인터 자리를 잊고, 놓거나 끝나면 자동 스크롤을 멈춘다.
  const dragging = drag !== null;
  useEffect(() => {
    lastPointer.current = null;
    if (!dragging) setAutoScroll(0);
  }, [dragging, setAutoScroll]);
  useEffect(() => () => cancelAnimationFrame(autoScroll.current.frame ?? 0), []);

  /**
   * 끄는 동안 포인터가 보이는 목록의 아래 가장자리(떠 있는 휴지통의 위쪽 선, 접혀 있으면 휴지통 줄 바로 위)나
   * 위 가장자리 32px 안에 있으면 그쪽으로 자동 스크롤한다. 목록 안 옮기기와 되살리기 모두.
   */
  function autoScrollAt(y: number) {
    const nav = listsRef.current!.querySelector<HTMLElement>(".tree");
    if (!nav) return;
    const { top, bottom: navBottom } = nav.getBoundingClientRect();
    const bottom = trashOpen && trashHeight !== null ? listsRef.current!.getBoundingClientRect().bottom - trashHeight : navBottom;
    setAutoScroll(y < bottom && y >= bottom - AUTO_SCROLL_EDGE ? 1 : y >= top && y < top + AUTO_SCROLL_EDGE ? -1 : 0);
  }

  const searching = props.results !== undefined;
  useEffect(() => {
    const nav = listsRef.current!.querySelector<HTMLElement>(".tree, .results");
    if (!nav) return;
    // 줄이 늘거나 줄 때(목록 내용 크기), 창 크기가 바뀔 때(목록 칸 크기) 다시 본다.
    const check = () => setClipped(nav.scrollHeight > nav.clientHeight);
    const observer = new ResizeObserver(check);
    observer.observe(nav);
    if (nav.firstElementChild) observer.observe(nav.firstElementChild);
    check();
    return () => observer.disconnect();
  }, [props.load, searching]);

  const classes = ["side-lists"];
  if (trashOpen) classes.push("is-trash-open");
  else if (clipped) classes.push("is-clipped");
  if (drag?.dir === "") classes.push("is-drop-root");
  return (
    <div
      ref={listsRef}
      className={classes.join(" ")}
      style={trashOpen && trashHeight !== null ? ({ "--trash-open-h": `${trashHeight}px` } as CSSProperties) : undefined}
      // 줄·자리 표시 줄이 끌기 이벤트를 멈추기 전에 본다.
      onDragOverCapture={(e) => {
        if (drag) autoScrollAt(e.clientY);
      }}
      onDragLeave={(e) => {
        const r = listsRef.current!.getBoundingClientRect();
        if (e.clientX <= r.left || e.clientX >= r.right || e.clientY <= r.top || e.clientY >= r.bottom) setAutoScroll(0);
      }}
    >
      {searching ? props.results : <TreeList {...props} drag={drag} setDrag={setDrag} lastPointer={lastPointer} />}
      <Trash
        load={props.trash}
        open={trashOpen}
        onToggle={() => setTrashOpen((o) => !o)}
        onHeight={setTrashHeight}
        drag={drag}
        setDrag={setDrag}
        onDelete={props.onDelete}
        onPurge={props.onPurge}
        onEmpty={props.onEmptyTrash}
      />
    </div>
  );
}

function TreeList(props: Props & DragState) {
  const { load } = props;
  const showLoading = useDelayed(load.status === "loading", LOADING_DELAY_MS);

  if (load.status === "loading") {
    return showLoading ? (
      <div className="tree tree--loading" aria-busy="true" aria-label="노트 목록을 읽는 중">
        <span className="skel w3" />
        <span className="skel w2" />
        <span className="skel w4" />
        <span className="skel w1" />
        <span className="skel w3" />
      </div>
    ) : (
      <div className="tree" aria-busy="true" />
    );
  }
  if (load.status === "error") {
    return (
      <div className="tree tree--msg" role="alert">
        <strong>노트 폴더를 열지 못했습니다</strong>
        <p>
          노트 폴더를 읽을 수 없습니다. 문서 폴더의 <code>Mindleaf</code>가 있는지, 시스템 설정에서 이 앱의 문서 폴더
          접근이 허용돼 있는지 확인한 뒤 다시 여세요.
        </p>
      </div>
    );
  }
  return <TreeRows {...props} nodes={load.nodes} />;
}

function TreeRows(props: Props & DragState & { nodes: TreeNode[] }) {
  const { nodes, expanded, selected, openNote, onActivate, onSetExpanded, renaming, focusRequest, drag, setDrag, lastPointer } =
    props;
  const rows = useMemo(() => visibleRows(nodes, expanded), [nodes, expanded]);
  const [focused, setFocused] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [renameError, setRenameError] = useState<RenameError | null>(null);
  const renameErrorId = useId();
  const navRef = useRef<HTMLElement>(null);
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const { tip, schedule: scheduleTip, hide: hideTip } = useNameTip();
  const placeholder = useMemo(() => drag && placeholderAt(rows, nodes, expanded, drag), [rows, nodes, expanded, drag]);

  useEffect(() => setRenameError(null), [renaming]);

  // 메뉴·이름 입력·끌기가 시작되면 사라진다.
  useEffect(hideTip, [hideTip, menu, renaming, drag?.node]);

  useEffect(() => {
    if (!focusRequest) return;
    if (!focusRequest.scrollOnly) focusRow(focusRequest.path);
    else rowElement(focusRequest.path)?.scrollIntoView({ block: "nearest" });
    // 요청마다 한 번만 옮긴다.
  }, [focusRequest]);

  // 목록의 탭 정지는 하나다: 포커스를 받았던 줄, 없으면 선택된 줄, 없으면 첫 줄.
  const tabStop =
    [focused, selected].find((p) => p !== null && rows.some((r) => r.node.path === p)) ?? rows[0]?.node.path ?? null;

  function rowElement(path: string) {
    return listRef.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`);
  }

  function focusRow(path: string) {
    setFocused(path);
    rowElement(path)?.focus();
  }

  /** 줄의 메뉴를 연다. 줄을 선택하거나 열지 않는다. */
  function openRowMenu(node: TreeNode, keyboard: boolean) {
    const row = listRef.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(node.path)}"]`);
    if (row) {
      const anchor = { kind: "row", rect: row.getBoundingClientRect(), listRect: navRef.current!.getBoundingClientRect() } as const;
      setMenu({ node, anchor, keyboard });
    }
  }

  function closeMenu(restoreFocus: boolean) {
    const node = menu?.node;
    setMenu(null);
    if (!restoreFocus) return;
    // 빈 곳에서 연 메뉴는 목록의 탭 정지 줄로 돌아간다.
    const path = node?.path ?? tabStop;
    if (path !== null) focusRow(path);
  }

  function menuItems(node: TreeNode | null): MenuItem[] {
    const dir = node ? node.path : "";
    const create: MenuItem[] = [
      { label: "새 노트", run: () => props.onNewNote(dir) },
      { label: "새 폴더", run: () => props.onNewFolder(dir) },
    ];
    if (!node) return create;
    const rename: MenuItem = { label: "이름 바꾸기", shortcut: "F2", run: () => props.onRenameStart(node) };
    // 되살릴 수 있으므로 위험색을 쓰지 않는다(design.md).
    const remove: MenuItem = { label: "삭제", shortcut: isMac ? "⌘⌫" : "Del", separatorBefore: true, run: () => void deleteRow(node) };
    return node.kind === "folder" ? [...create, rename, remove] : [rename, remove];
  }

  /**
   * 메뉴·키로 지운다. 지우면 키보드 포커스는 다음 줄(폴더면 그 폴더 밖의 다음 줄), 없으면 앞 줄, 그것도 없으면 휴지통 줄로 간다.
   * 이름 입력 칸이 열린 줄은 지우지 않는다.
   */
  async function deleteRow(node: TreeNode) {
    if (node.path === renaming) return;
    const index = rows.findIndex((r) => r.node.path === node.path);
    let next = index + 1;
    while (next < rows.length && rows[next].depth > rows[index].depth) next++;
    const target = rows[next] ?? rows[index - 1];
    // 지우지 못했으면 메뉴로 지우려던 경우에도 포커스는 그 줄로 돌아간다.
    if (!(await props.onDelete(node))) focusRow(node.path);
    else if (target) focusRow(target.node.path);
    else navRef.current?.closest(".side-lists")?.querySelector<HTMLElement>(".row--trash")?.focus();
  }

  /** 목록의 빈 곳: 줄이 아닌 목록 칸 자체. */
  const isEmptyArea = (target: EventTarget) => target === navRef.current || target === listRef.current;

  /** 끄는 동안 포인터 아래가 바뀌었다(`over`: 줄, 빈 곳이면 null, 놓을 곳이 아니면 undefined). 놓을 수 있으면 받는다. */
  function dragOver(e: DragEvent, over: TreeNode | null | undefined) {
    if (!drag) return;
    const still = lastPointer.current?.x === e.clientX && lastPointer.current?.y === e.clientY;
    lastPointer.current = { x: e.clientX, y: e.clientY };
    // 휴지통 항목은 어느 폴더로든(최상위 포함) 되살린다. 목록의 줄은 지금 든 폴더와 자기 아래로는 옮기지 않는다.
    const dir = still ? drag.dir : over === undefined ? null : drag.from === "trash" ? restoreDir(over) : dropDir(drag.node, over);
    if (dir !== null) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
    } else {
      e.dataTransfer.dropEffect = "none";
    }
    if (dir !== drag.dir || drag.toTrash) setDrag({ ...drag, dir, toTrash: false });
  }

  function startDrag(e: DragEvent, node: TreeNode) {
    setMenu(null);
    setDrag({ from: "tree", node, dir: null, toTrash: false });
    lastPointer.current = null;
    beginDrag(e, node, navRef.current!);
  }

  function onKeyDown(e: KeyboardEvent, index: number) {
    const { node, parent } = rows[index];
    if ((e.key === "F10" && e.shiftKey) || e.key === "ContextMenu") {
      e.preventDefault();
      openRowMenu(node, true);
      return;
    }
    // Finder·VS Code처럼 Delete와 ⌘⌫(Windows는 Delete만)로 휴지통에 보낸다.
    if (e.key === "Delete" || (isMac && e.key === "Backspace" && hasModKey(e))) {
      e.preventDefault();
      void deleteRow(node);
      return;
    }
    const isOpenFolder = node.kind === "folder" && expanded.has(node.path);
    switch (e.key) {
      case "ArrowDown":
        if (index + 1 < rows.length) focusRow(rows[index + 1].node.path);
        break;
      case "ArrowUp":
        if (index > 0) focusRow(rows[index - 1].node.path);
        break;
      case "ArrowRight":
        if (node.kind === "folder" && !isOpenFolder) onSetExpanded(node.path, true);
        else if (isOpenFolder && rows[index + 1]?.parent === node.path) focusRow(rows[index + 1].node.path);
        break;
      case "ArrowLeft":
        if (isOpenFolder) onSetExpanded(node.path, false);
        else if (parent !== null) focusRow(parent);
        break;
      case "Home":
        if (rows.length) focusRow(rows[0].node.path);
        break;
      case "End":
        if (rows.length) focusRow(rows[rows.length - 1].node.path);
        break;
      // VS Code 탐색기처럼: Space는 열기(폴더는 펼침/접힘), Enter·F2는 이름 바꾸기(사용자 요청).
      case " ":
        onActivate(node);
        break;
      case "Enter":
      case "F2":
        // 한글 조합을 끝내는 Enter는 이름 바꾸기를 시작하지 않는다.
        if (e.nativeEvent.isComposing) return;
        props.onRenameStart(node);
        break;
      default:
        return;
    }
    e.preventDefault();
  }

  /** 놓았을 때 들어갈 자리에 끼우는 줄. 그 위에 놓으면 같은 폴더(또는 최상위)로 간다. 화면 낭독기에는 읽히지 않는다. */
  function placeholderRow({ node, depth }: Placeholder) {
    return (
      <li
        key=":placeholder"
        role="none"
        aria-hidden="true"
        className={`row row--placeholder ${node.kind === "folder" ? "row--folder" : "row--note"}`}
        style={{ "--d": depth } as CSSProperties}
        onDragOver={(e) => {
          e.stopPropagation();
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          lastPointer.current = { x: e.clientX, y: e.clientY };
        }}
      >
        {node.kind === "folder" && <ChevronIcon />}
        <span className="name">{node.name}</span>
      </li>
    );
  }

  return (
    <nav
      className={drag?.dir === "" ? "tree is-drop-root" : "tree"}
      aria-label="노트 목록"
      ref={navRef}
      onScroll={hideTip}
      onDragOver={(e) => {
        // 줄 위는 줄이 받는다. 줄이 아닌 곳(오류 줄·빈 폴더 표시)에는 놓지 않는다.
        if ((e.target as Element).closest('[role="treeitem"]')) return;
        dragOver(e, isEmptyArea(e.target) ? null : undefined);
      }}
      onDragLeave={(e) => {
        // WebKit은 relatedTarget을 비워 보낼 때가 있어 포인터가 목록 칸을 벗어났는지로 본다.
        const r = navRef.current!.getBoundingClientRect();
        const outside = e.clientX <= r.left || e.clientX >= r.right || e.clientY <= r.top || e.clientY >= r.bottom;
        if (drag && outside && drag.dir !== null) setDrag({ ...drag, dir: null });
      }}
      onDrop={(e) => {
        e.preventDefault();
        if (drag && drag.dir !== null) {
          if (drag.from === "trash") props.onRestore(drag.node, drag.dir);
          else props.onMove(drag.node, drag.dir);
        }
        setDrag(null);
      }}
      onClick={(e) => {
        if (isEmptyArea(e.target)) props.onClearSelection();
      }}
      onContextMenu={(e) => {
        if (!isEmptyArea(e.target)) return;
        e.preventDefault();
        setMenu({
          node: null,
          anchor: { kind: "point", y: e.clientY, listRect: navRef.current!.getBoundingClientRect() },
          keyboard: false,
        });
      }}
    >
      <ul role="tree" aria-label="노트 목록" ref={listRef}>
        {/* 줄마다 배열이 아니라 key가 붙은 평평한 목록으로 둔다: 배열로 두면 앞 줄이 사라질 때 뒤 줄이 모두 새로 만들어져 포커스를 잃는다 */}
        {rows.flatMap((row, index) => {
          const { node, depth } = row;
          const isFolder = node.kind === "folder";
          const isOpen = isFolder && expanded.has(node.path);
          const isRenaming = node.path === renaming;
          const classes = ["row", isFolder ? "row--folder" : "row--note"];
          const menuHere = menu?.node?.path === node.path;
          if (node.path === selected) classes.push("is-selected");
          if (isRenaming) classes.push("is-renaming");
          if (menuHere) classes.push("is-menu");
          if (drag?.from === "tree" && drag.node.path === node.path) classes.push("is-dragging");
          if (drag?.dir === node.path) classes.push("is-drop");
          const item = (
            <li
              key={node.path}
              role="treeitem"
              data-path={node.path}
              className={classes.join(" ")}
              style={{ "--d": depth } as CSSProperties}
              tabIndex={node.path === tabStop ? 0 : -1}
              aria-level={depth + 1}
              aria-expanded={isFolder ? isOpen : undefined}
              aria-selected={node.path === selected}
              aria-current={node.path === openNote ? "page" : undefined}
              onClick={() => {
                if (isRenaming) return;
                setFocused(node.path);
                onActivate(node);
              }}
              onFocus={(e) => {
                setFocused(node.path);
                if (e.target === e.currentTarget && e.currentTarget.matches(":focus-visible")) {
                  scheduleTip(e.currentTarget, node.name);
                }
              }}
              onBlur={hideTip}
              onMouseEnter={(e) => {
                if (!drag && !menu) scheduleTip(e.currentTarget, node.name);
              }}
              onMouseLeave={hideTip}
              onKeyDown={(e) => onKeyDown(e, index)}
              onContextMenu={(e) => {
                e.preventDefault();
                if (!isRenaming) openRowMenu(node, false);
              }}
              draggable={!isRenaming}
              onDragStart={(e) => startDrag(e, node)}
              onDragOver={(e) => dragOver(e, node)}
              onDragEnd={() => setDrag(null)}
            >
              {isFolder && <ChevronIcon />}
              {isRenaming ? (
                <RenameField
                  name={node.name}
                  errorId={renameErrorId}
                  error={renameError}
                  onError={setRenameError}
                  onSubmit={(name) => props.onRenameSubmit(node, name)}
                  onCancel={() => props.onRenameCancel(node)}
                />
              ) : (
                <>
                  <span className="name">{node.name}</span>
                  <button
                    type="button"
                    className="row-more"
                    tabIndex={-1}
                    aria-label={`${node.name} 더 보기`}
                    aria-haspopup="menu"
                    aria-expanded={menuHere}
                    onClick={(e) => {
                      // 줄의 클릭(열기·펼치기)이 함께 일어나지 않게 한다.
                      e.stopPropagation();
                      openRowMenu(node, e.detail === 0);
                    }}
                  >
                    <MoreIcon />
                  </button>
                </>
              )}
            </li>
          );
          const after =
            isRenaming && renameError ? (
              <li key={`${node.path}/:error`} role="none" className="row-error" style={{ "--d": depth } as CSSProperties}>
                <AlertIcon />
                <span id={renameErrorId} role="alert">
                  {RENAME_ERROR_TEXT[renameError]}
                </span>
              </li>
            ) : null;
          const before = placeholder?.index === index ? placeholderRow(placeholder) : null;
          if (isOpen && node.children.length === 0) {
            return [
              before,
              item,
              after,
              <li key={`${node.path}/:empty`} role="none" className="row row--empty" style={{ "--d": depth + 1 } as CSSProperties}>
                비어 있음
              </li>,
            ];
          }
          return [before, item, after];
        })}
        {placeholder?.index === rows.length && placeholderRow(placeholder)}
      </ul>
      {tip && <NameTip {...tip} />}
      {menu && (
        <RowMenu
          label={menu.node?.name ?? "노트 목록"}
          items={menuItems(menu.node)}
          anchor={menu.anchor}
          keyboard={menu.keyboard}
          onClose={closeMenu}
        />
      )}
    </nav>
  );
}

interface Placeholder {
  node: TreeNode;
  depth: number;
  /** 이 번호의 줄 앞에 끼운다(`rows.length`면 맨 끝). */
  index: number;
}

/**
 * 자리 표시 줄의 자리: 놓일 폴더가 펼쳐져 있거나 최상위일 때, 끌던 항목이 들어갈 정렬 자리(폴더 먼저, 이름 순).
 * 놓일 폴더가 접혀 있거나 놓을 수 없으면 null.
 */
function placeholderAt(
  rows: Row[],
  nodes: TreeNode[],
  expanded: ReadonlySet<string>,
  drag: Drag,
): Placeholder | null {
  const { node, dir } = drag;
  if (dir === null || (dir !== "" && !expanded.has(dir))) return null;
  const siblings = dir === "" ? nodes : findChildren(nodes, dir);
  if (!siblings) return null;
  const isBefore = (a: TreeNode) =>
    a.kind !== node.kind ? a.kind === "folder" : compareNames(a.name, node.name) <= 0;
  const next = siblings.find((s) => !isBefore(s));
  const parentIndex = dir === "" ? -1 : rows.findIndex((r) => r.node.path === dir);
  const depth = parentIndex < 0 ? 0 : rows[parentIndex].depth + 1;
  if (next) {
    const index = rows.findIndex((r) => r.node.path === next.path);
    return { node, depth, index };
  }
  // 마지막 자리: 놓일 폴더의 펼쳐진 줄이 모두 끝난 다음.
  let index = parentIndex + 1;
  while (index < rows.length && rows[index].depth >= depth) index++;
  return { node, depth, index };
}

function findChildren(nodes: TreeNode[], path: string): TreeNode[] | null {
  for (const node of nodes) {
    if (node.kind !== "folder") continue;
    if (node.path === path) return node.children;
    if (path.startsWith(`${node.path}/`)) return findChildren(node.children, path);
  }
  return null;
}

function useDelayed(on: boolean, delayMs: number): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!on) {
      setShown(false);
      return;
    }
    const timer = setTimeout(() => setShown(true), delayMs);
    return () => clearTimeout(timer);
  }, [on, delayMs]);
  return on && shown;
}
