import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

/** 목차의 한 항목: `#`~`######` 헤딩. `from`은 그 헤딩 줄의 맨 앞이다. */
export interface Heading {
  /** 1~6. */
  level: number;
  /** `#` 기호를 뺀 글자. 없으면 빈 글자(`제목 없음`으로 보인다). */
  text: string;
  from: number;
}

/** 열린 노트의 목차: 헤딩들과 지금 위치(커서 위쪽에서 가장 가까운 헤딩의 차례, 첫 헤딩보다 위면 -1). */
export interface Outline {
  headings: Heading[];
  now: number;
}

/**
 * 편집기가 쓰고 목차 칸이 읽는 열린 노트의 목차. 노트가 열려 있지 않으면 null.
 * 커서가 움직일 때마다 바뀌므로 노트 화면 전체가 아니라 목차 칸만 다시 그린다.
 */
export interface OutlineStore {
  get: () => Outline | null;
  set: (outline: Outline | null) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createOutlineStore(): OutlineStore {
  let outline: Outline | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => outline,
    set(next) {
      if (next === outline) return;
      outline = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** 문서 전체의 구문 트리를 기다리는 시간. 넘기면 지금까지의 트리로 모으고, 나머지는 파싱이 끝날 때 다시 모은다. */
const PARSE_BUDGET_MS = 100;

/**
 * 문서 전체의 `#` 헤딩. 구문 트리로 알아보므로 코드 블록 안의 `#` 줄과 밑줄로 만든 헤딩(`===`, `---`)은 들지 않는다.
 * 편집기의 트리는 보이는 곳 근처까지만 만들어져 있을 수 있어 끝까지 파싱한 트리를 쓴다.
 */
export function readHeadings(state: EditorState): Heading[] {
  const tree = ensureSyntaxTree(state, state.doc.length, PARSE_BUDGET_MS) ?? syntaxTree(state);
  const headings: Heading[] = [];
  tree.iterate({
    enter(node) {
      const heading = /^ATXHeading(\d)$/.exec(node.name);
      if (!heading) return;
      // 여는 `#` 뒤부터 닫는 `#`(있으면) 앞까지가 글자다.
      const marks = node.node.getChildren("HeaderMark");
      const from = marks[0]?.to ?? node.from;
      const to = marks.length > 1 ? marks[marks.length - 1].from : node.to;
      headings.push({
        level: +heading[1],
        text: state.sliceDoc(from, Math.max(from, to)).trim(),
        from: state.doc.lineAt(node.from).from,
      });
      return false;
    },
  });
  return headings;
}

/** 커서(`head`)가 속한 헤딩: 커서 위쪽에서 가장 가까운 헤딩(그 줄 포함)의 차례. 첫 헤딩보다 위면 -1. */
export function nowIndex(headings: Heading[], head: number): number {
  let now = -1;
  for (let i = 0; i < headings.length && headings[i].from <= head; i++) now = i;
  return now;
}

function sameHeadings(a: Heading[], b: Heading[]): boolean {
  return a.length === b.length && a.every((h, i) => h.level === b[i].level && h.text === b[i].text && h.from === b[i].from);
}

/** 본문·커서·구문 트리가 바뀔 때 목차를 다시 모아 `store`에 쓴다. 바뀐 것이 없으면 쓰지 않는다. */
export function outlineReporter(store: OutlineStore) {
  const report = (state: EditorState, headings?: Heading[]) => {
    const prev = store.get();
    const next = headings ?? readHeadings(state);
    const list = prev && sameHeadings(prev.headings, next) ? prev.headings : next;
    const now = nowIndex(list, state.selection.main.head);
    if (!prev || list !== prev.headings || now !== prev.now) store.set({ headings: list, now });
  };
  return [
    EditorView.updateListener.of((update) => {
      const reparsed = syntaxTree(update.state) !== syntaxTree(update.startState);
      if (update.docChanged || reparsed) report(update.state);
      else if (update.selectionSet) report(update.state, store.get()?.headings);
    }),
  ];
}
