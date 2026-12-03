import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { TreeNode } from "../store";
import { AlertIcon, ChevronIcon } from "./Icons";
import { RENAME_ERROR_TEXT, RenameField, type RenameError, type RenameResult } from "./RenameField";

export type TreeLoad = { status: "loading" } | { status: "error" } | { status: "ready"; nodes: TreeNode[] };

interface Props {
  load: TreeLoad;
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
  /** 이 줄로 키보드 포커스를 옮긴다(`seq`가 바뀔 때마다). 이름을 바꾸거나 옮겨 경로가 바뀐 줄에 쓴다. */
  focusRequest: { path: string; seq: number } | null;
}

interface Row {
  node: TreeNode;
  depth: number;
  parent: string | null;
}

/** 읽는 데 이만큼 넘게 걸릴 때만 읽는 중 표시를 보인다. */
const LOADING_DELAY_MS = 200;

export function Tree(props: Props) {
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
          문서 폴더의 <code>c2kim-notes</code>를 읽을 수 없습니다. 시스템 설정에서 이 앱의 문서 폴더 접근을 허용한 뒤
          앱을 다시 열어 주세요.
        </p>
      </div>
    );
  }
  return <TreeRows {...props} nodes={load.nodes} />;
}

function TreeRows(props: Props & { nodes: TreeNode[] }) {
  const { nodes, expanded, selected, openNote, onActivate, onSetExpanded, renaming, focusRequest } = props;
  const rows = useMemo(() => visibleRows(nodes, expanded), [nodes, expanded]);
  const [focused, setFocused] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [renameError, setRenameError] = useState<RenameError | null>(null);
  const renameErrorId = useId();

  useEffect(() => setRenameError(null), [renaming]);

  useEffect(() => {
    if (focusRequest) focusRow(focusRequest.path);
    // 요청마다 한 번만 옮긴다.
  }, [focusRequest]);

  // 목록의 탭 정지는 하나다: 포커스를 받았던 줄, 없으면 선택된 줄, 없으면 첫 줄.
  const tabStop =
    [focused, selected].find((p) => p !== null && rows.some((r) => r.node.path === p)) ?? rows[0]?.node.path ?? null;

  function focusRow(path: string) {
    setFocused(path);
    listRef.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)?.focus();
  }

  function onKeyDown(e: KeyboardEvent, index: number) {
    const { node, parent } = rows[index];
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
      case "Enter":
      case " ":
        onActivate(node);
        break;
      case "F2":
        props.onRenameStart(node);
        break;
      default:
        return;
    }
    e.preventDefault();
  }

  return (
    <nav className="tree" aria-label="노트 목록">
      <ul role="tree" aria-label="노트 목록" ref={listRef}>
        {rows.map((row, index) => {
          const { node, depth } = row;
          const isFolder = node.kind === "folder";
          const isOpen = isFolder && expanded.has(node.path);
          const isRenaming = node.path === renaming;
          const classes = ["row", isFolder ? "row--folder" : "row--note"];
          if (node.path === selected) classes.push("is-selected");
          if (isRenaming) classes.push("is-renaming");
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
              title={node.name}
              onClick={() => {
                if (isRenaming) return;
                setFocused(node.path);
                onActivate(node);
              }}
              onFocus={() => setFocused(node.path)}
              onKeyDown={(e) => onKeyDown(e, index)}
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
                <span className="name">{node.name}</span>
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
          if (isOpen && node.children.length === 0) {
            return [
              item,
              after,
              <li key={`${node.path}/:empty`} role="none" className="row row--empty" style={{ "--d": depth + 1 } as CSSProperties}>
                비어 있음
              </li>,
            ];
          }
          return [item, after];
        })}
      </ul>
    </nav>
  );
}

function visibleRows(nodes: TreeNode[], expanded: ReadonlySet<string>, depth = 0, parent: string | null = null): Row[] {
  return nodes.flatMap((node) => {
    const row: Row = { node, depth, parent };
    if (node.kind === "folder" && expanded.has(node.path)) {
      return [row, ...visibleRows(node.children, expanded, depth + 1, node.path)];
    }
    return [row];
  });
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
