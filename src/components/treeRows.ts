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
