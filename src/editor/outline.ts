import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";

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

/** 한 번에 문서 끝까지 파싱하는 데 쓰는 시간. 넘기면 지금까지의 트리로 모으고 나머지는 조각으로 나눠 이어 파싱한다. */
const PARSE_BUDGET_MS = 50;
/** 남은 파싱을 이어 할 때 한 조각의 시간과 조각 사이의 쉼. 그사이 입력을 받는다. */
const PARSE_STEP_MS = 20;
const PARSE_PAUSE_MS = 10;

/**
 * 문서 전체의 `#` 헤딩. 구문 트리로 알아보므로 코드 블록 안의 `#` 줄과 밑줄로 만든 헤딩(`===`, `---`)은 들지 않는다.
 * 편집기의 트리는 보이는 곳 근처까지만 만들어져 있을 수 있어(CodeMirror는 보이는 곳 뒤 일부까지만 파싱하고 멈출 수 있다)
 * 끝까지 파싱한 트리를 쓴다. `budget` 안에 끝나지 않으면 지금까지의 트리로 모으고 `complete`가 false다.
 */
export function readHeadings(state: EditorState, budget = PARSE_BUDGET_MS): { headings: Heading[]; complete: boolean } {
  const full = ensureSyntaxTree(state, state.doc.length, budget);
  const tree = full ?? syntaxTree(state);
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
  return { headings, complete: full !== null };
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

/** 목차(헤딩·지금 위치)를 `store`에 쓴다. 바뀐 것이 없으면 쓰지 않는다. */
function write(store: OutlineStore, state: EditorState, next: Heading[]) {
  const prev = store.get();
  const list = prev && sameHeadings(prev.headings, next) ? prev.headings : next;
  const now = nowIndex(list, state.selection.main.head);
  if (!prev || list !== prev.headings || now !== prev.now) store.set({ headings: list, now });
}

/** 열 때와 본문·커서·구문 트리가 바뀔 때 목차를 다시 모아 `store`에 쓴다. */
export function outlineReporter(store: OutlineStore) {
  return ViewPlugin.fromClass(
    class {
      /** 문서 끝까지 파싱하지 못했을 때 이어 파싱하는 타이머. */
      timer: ReturnType<typeof setTimeout> | undefined;

      constructor(readonly view: EditorView) {
        this.collect(view.state);
      }

      update(update: ViewUpdate) {
        if (update.docChanged || syntaxTree(update.state) !== syntaxTree(update.startState)) this.collect(update.state);
        else if (update.selectionSet) write(store, update.state, store.get()?.headings ?? []);
      }

      collect(state: EditorState, budget?: number) {
        const { headings, complete } = readHeadings(state, budget);
        write(store, state, headings);
        clearTimeout(this.timer);
        // 남은 파싱은 입력을 막지 않게 조각으로 이어 한다. 매번 그때의 최신 문서로 하므로 이전 편집본의 결과는 남지 않는다.
        if (!complete) this.timer = setTimeout(() => this.collect(this.view.state, PARSE_STEP_MS), PARSE_PAUSE_MS);
      }

      destroy() {
        clearTimeout(this.timer);
      }
    },
  );
}
