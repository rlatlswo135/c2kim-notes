import type { DragEvent } from "react";
import type { TreeNode } from "../store";

/** 화면에 보이는 줄 하나: 펼친 폴더 안의 항목까지 위에서부터 차례로. */
export interface Row {
  node: TreeNode;
  depth: number;
  /** 든 폴더의 경로. 맨 위 단계면 null. */
  parent: string | null;
}

/** 펼친 폴더(`expanded`)의 안까지 보이는 줄을 차례로. 노트 목록과 휴지통이 같이 쓴다. */
export function visibleRows(nodes: TreeNode[], expanded: ReadonlySet<string>, depth = 0, parent: string | null = null): Row[] {
  return nodes.flatMap((node) => {
    const row: Row = { node, depth, parent };
    if (node.kind === "folder" && expanded.has(node.path)) {
      return [row, ...visibleRows(node.children, expanded, depth + 1, node.path)];
    }
    return [row];
  });
}

/** 끄는 동안 넘기는 데이터의 종류. 목록 칸 안에서만 받는다. */
const DRAG_TYPE = "application/x-c2kim-note-path";

/**
 * 끌기를 시작한다. 글자(text/plain)로 넘기지 않는다: 편집 영역에 놓으면 이름이 본문에 들어간다. 목록 밖에 놓으면 아무 일도 없어야 한다.
 * 포인터 옆에는 줄 전체가 아니라 이름만 있는 작은 조각이 따라온다(`host` 안에 잠깐 그려 끌기 이미지로 찍고 지운다).
 */
export function beginDrag(e: DragEvent, node: TreeNode, host: HTMLElement) {
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData(DRAG_TYPE, node.path);
  const ghost = document.createElement("div");
  ghost.className = "drag-ghost";
  ghost.textContent = node.name;
  ghost.style.left = `${e.clientX}px`;
  ghost.style.top = `${e.clientY}px`;
  host.appendChild(ghost);
  e.dataTransfer.setDragImage(ghost, -12, -8);
  setTimeout(() => ghost.remove());
}
