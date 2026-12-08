import { syntaxTree } from "@codemirror/language";
import { MapMode, StateField, type EditorState } from "@codemirror/state";
import { keymap, ViewPlugin, WidgetType, type EditorView, type ViewUpdate } from "@codemirror/view";
import katex from "katex";
import "katex/dist/katex.min.css";
import { editNote, enterHidden, enterOnPress, failState } from "./figure";
import { foldBody, foldField } from "./fold";

/*
 * 수식(S012): 글 안의 `$…$`과, 줄의 맨 앞에서 `$$`만 있는 줄부터 다음 `$$`만 있는 줄까지의 수식 블록(한 줄 `$$ … $$`도 블록이다).
 * 파서가 `$`를 몰라 수식 블록이 문단·목록·제목으로 읽히므로 글자의 모양으로 알아본다(각주와 같다). 코드 안의 것은 수식이 아니고,
 * 표의 줄과 수식 블록의 줄에서는 글 안 수식을 알아보지 않는다. 블록은 커서가 놓인 빈 줄에서는 끊기지 않으므로 선택이 바뀌어도 다시 모은다.
 */

export interface InlineMath {
  /** 여는 `$`와 닫는 `$` 바로 뒤. */
  from: number;
  to: number;
  tex: string;
}

export interface MathBlock {
  /** 여는 줄의 맨 앞과 닫는 줄의 끝. 한 줄짜리 블록은 같은 줄이다. */
  from: number;
  to: number;
  /** 여는 `$$`의 끝과 닫는 `$$`의 맨 앞. 그 사이가 수식의 원문이다. */
  openTo: number;
  closeFrom: number;
  /** 원문 줄들(한 줄짜리는 `$$` 사이의 글). 글자가 하나도 없으면 그릴 것이 없다. */
  tex: string;
  oneLine: boolean;
}

export interface MathMarks {
  inline: InlineMath[];
  blocks: MathBlock[];
}

const FENCE = /^\$\$[ \t]*$/;
const ONE_LINE = /^\$\$(.*\S.*)\$\$[ \t]*$/;

/** `pos`의 글자 바로 앞의 역슬래시가 홀수 개면 이스케이프한 글자다. */
function escaped(text: string, pos: number): boolean {
  let n = 0;
  while (pos - n - 1 >= 0 && text[pos - n - 1] === "\\") n++;
  return n % 2 === 1;
}

const blank = (c: string | undefined) => c === undefined || /\s/.test(c);

/**
 * 한 줄 안의 글 안 수식(GitHub와 같은 규칙): 여는 `$`의 바로 뒤와 닫는 `$`의 바로 앞은 띄어쓰기가 아니고, 닫는 `$`의 바로 뒤는 숫자가 아니다.
 * 이스케이프한 `\$`, 붙은 `$$`, `skip`(줄 안 거리, 인라인 코드)의 `$`는 여닫는 기호가 아니다. 안이 비면 수식이 아니다.
 */
function inlineSpans(text: string, skip: (at: number) => boolean): { from: number; to: number }[] {
  const marks: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "$") continue;
    let end = i;
    while (text[end + 1] === "$") end++;
    if (end === i && !escaped(text, i) && !skip(i)) marks.push(i);
    i = end;
  }
  const spans: { from: number; to: number }[] = [];
  for (let a = 0; a < marks.length; a++) {
    const open = marks[a];
    if (blank(text[open + 1])) continue;
    const b = marks.findIndex((close, k) => k > a && close > open + 1 && !blank(text[close - 1]) && !/\d/.test(text[close + 1] ?? ""));
    if (b < 0) continue;
    spans.push({ from: open, to: marks[b] + 1 });
    a = b;
  }
  return spans;
}

function readMath(state: EditorState): MathMarks {
  const { doc } = state;
  const tree = syntaxTree(state);
  const codeLines = new Set<number>();
  const tableLines = new Set<number>();
  const inlineCode: { from: number; to: number }[] = [];
  tree.iterate({
    enter(node) {
      const lines = node.name === "FencedCode" || node.name === "CodeBlock" ? codeLines : node.name === "Table" ? tableLines : null;
      if (lines) {
        const last = doc.lineAt(node.to).number;
        for (let n = doc.lineAt(node.from).number; n <= last; n++) lines.add(n);
        return false;
      }
      if (node.name === "InlineCode") {
        inlineCode.push({ from: node.from, to: node.to });
        return false;
      }
    },
  });

  /** 줄이 든 곳: 문서 바로 아래면 -1, 펴진 접는 글의 내용이면 그 접는 글의 차례. 닫는 줄은 여는 줄과 같은 곳이어야 한다. */
  const bodies = (state.field(foldField, false) ?? []).map(foldBody);
  const place = (pos: number) => bodies.findIndex((b) => !!b && pos >= b.from && pos <= b.to);
  /** 여는 줄이 문서 바로 아래의 문단인지(목록·인용·표·코드·HTML 안이 아니다). 접는 글의 내용도 구문 트리에서는 문서 바로 아래다. */
  const topParagraph = (pos: number) => {
    for (let node = tree.resolveInner(pos, 1); node.parent; node = node.parent) {
      if (node.parent.name === "Document") return node.name === "Paragraph";
    }
    return false;
  };
  const cursorLines = new Set(state.selection.ranges.map((r) => doc.lineAt(r.head).number));

  const blocks: MathBlock[] = [];
  const blockLines = new Set<number>();
  for (let n = 1; n <= doc.lines; n++) {
    const line = doc.line(n);
    if (codeLines.has(n) || (n > 1 && doc.line(n - 1).text.trim()) || !topParagraph(line.from)) continue;
    const one = ONE_LINE.exec(line.text);
    if (one && !FENCE.test(line.text)) {
      blocks.push({ from: line.from, to: line.to, openTo: line.from + 2, closeFrom: line.from + 2 + one[1].length, tex: one[1], oneLine: true });
      blockLines.add(n);
      continue;
    }
    if (!FENCE.test(line.text)) continue;
    const where = place(line.from);
    for (let m = n + 1; m <= doc.lines; m++) {
      const close = doc.line(m);
      // 빈 줄은 블록을 끊는다: 닫지 않은 `$$` 한 줄이 아래의 다른 블록까지 글을 삼키지 않게. 커서가 놓인 빈 줄만은 끊지 않는다.
      if (!close.text.trim() && !cursorLines.has(m)) break;
      if (!FENCE.test(close.text) || codeLines.has(m) || place(close.from) !== where) continue;
      blocks.push({ from: line.from, to: close.to, openTo: line.from + 2, closeFrom: close.from, tex: doc.sliceString(line.to + 1, Math.max(line.to + 1, close.from - 1)), oneLine: false });
      for (let k = n; k <= m; k++) blockLines.add(k);
      n = m;
      break;
    }
  }

  const inline: InlineMath[] = [];
  for (let n = 1; n <= doc.lines; n++) {
    if (codeLines.has(n) || tableLines.has(n) || blockLines.has(n)) continue;
    const line = doc.line(n);
    if (!line.text.includes("$")) continue;
    const inCode = (at: number) => inlineCode.some((c) => line.from + at >= c.from && line.from + at < c.to);
    for (const s of inlineSpans(line.text, inCode)) {
      inline.push({ from: line.from + s.from, to: line.from + s.to, tex: line.text.slice(s.from + 1, s.to - 1) });
    }
  }
  return { inline, blocks };
}

/** 문서의 수식. 문서·구문 트리·접는 글이 바뀌거나, 선택이 바뀌면(커서가 놓인 빈 줄은 블록을 끊지 않는다) 다시 모은다. 접는 글 다음에 둔다. */
export const mathField = StateField.define<MathMarks>({
  create: readMath,
  update(marks, tr) {
    const foldMoved = tr.state.field(foldField, false) !== tr.startState.field(foldField, false);
    if (tr.docChanged || tr.selection || foldMoved || syntaxTree(tr.state) !== syntaxTree(tr.startState)) return readMath(tr.state);
    return marks;
  },
});

export type TexResult = { html: string } | { error: string };

const rendered = new Map<string, TexResult>();

/**
 * KaTeX로 그린 HTML, 또는 읽지 못한 이유(앞머리 `KaTeX parse error: `를 뗀 것). 신뢰가 필요한 명령(`\href`·`\url` 등)은 꺼 둔다:
 * 노트는 다른 사람이 쓴 저장소에서 올 수 있다(story.md 범위 14). 같은 수식은 다시 그리지 않는다.
 */
export function renderTex(tex: string, display: boolean): TexResult {
  const key = (display ? "D" : "I") + tex;
  let result = rendered.get(key);
  if (!result) {
    try {
      result = { html: katex.renderToString(tex, { displayMode: display, throwOnError: true, trust: false, strict: "ignore" }) };
    } catch (e) {
      result = { error: (e instanceof Error ? e.message : String(e)).replace(/^KaTeX parse error: /, "") };
    }
    if (rendered.size > 500) rendered.clear();
    rendered.set(key, result);
  }
  return result;
}

/** KaTeX의 HTML을 요소로. */
function texElement(html: string): HTMLElement {
  const holder = document.createElement("span");
  holder.innerHTML = html;
  return holder.firstElementChild as HTMLElement;
}

/**
 * 글 안의 수식(커서가 그 줄에 없을 때): 원문 `$…$` 대신 KaTeX의 수식. 읽지 못하면 원문 글자 그대로를 고정폭과 점선 밑줄로 보인다.
 * 누르면 편집기가 그 자리에 커서를 놓아 원문이 드러난다(각주 번호와 같다).
 */
export class InlineMathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly raw: string,
  ) {
    super();
  }
  eq(other: InlineMathWidget) {
    return other.raw === this.raw;
  }
  toDOM() {
    const result = renderTex(this.tex, false);
    if ("html" in result) return texElement(result.html);
    const error = document.createElement("span");
    error.className = "cm-math-error";
    error.textContent = this.raw;
    return error;
  }
  ignoreEvent() {
    return false;
  }
}

/** 선택(커서)이 그 줄들(`from`이 든 줄부터 `to`가 든 줄까지)에 걸쳐 있는지. 걸쳐 있으면 블록을 고치는 중이다. */
export function blockEditing(state: EditorState, from: number, to: number): boolean {
  const { doc } = state;
  const first = doc.lineAt(from).number;
  const last = doc.lineAt(to).number;
  return state.selection.ranges.some((r) => doc.lineAt(r.from).number <= last && doc.lineAt(r.to).number >= first);
}

/**
 * 고치는 동안 블록마다 이 편집기에서 마지막으로 그려진 수식(HTML). 여는 줄의 맨 앞으로 찾고(변경에 따라 옮긴다, 여는 줄이 지워지면 버린다),
 * 커서가 블록을 떠나면 잊는다: 오류인 채로 다시 들어오면 오류 안내만 보인다(story.md 범위 5).
 */
class MathMemory {
  drawn = new Map<number, string>();
  update(update: ViewUpdate) {
    if (!update.docChanged && !update.selectionSet) return;
    const blocks = update.state.field(mathField).blocks;
    const kept = new Map<number, string>();
    for (const [at, html] of this.drawn) {
      const from = update.changes.mapPos(at, 1, MapMode.TrackDel);
      const block = from === null ? undefined : blocks.find((b) => b.from === from);
      if (block && blockEditing(update.state, block.from, block.to)) kept.set(block.from, html);
    }
    this.drawn = kept;
  }
}

const mathMemory = ViewPlugin.fromClass(MathMemory);

/**
 * 수식 블록의 그림. 커서가 블록 밖이면 원문 줄 전체를 대신하고, 안이면(`editing`: 여는 줄의 맨 앞) 닫는 줄 바로 아래에 놓인다. 두 상태에서 모양이 같다.
 * 가운데에 놓이고, 글 기둥보다 넓으면 가로로 스크롤된다(editor.css). 고치는 동안 읽지 못하면 마지막으로 그려진 수식을 두고 그 아래에 이유 한 줄을 보인다.
 */
export class MathBlockWidget extends WidgetType {
  constructor(
    readonly tex: string,
    /** 펴진 접는 글의 내용 안이다(세로선이 이어지게 `cm-fold-body`를 붙인다). */
    readonly body: boolean,
    readonly editing: number | null = null,
  ) {
    super();
  }
  eq(other: MathBlockWidget) {
    return other.tex === this.tex && other.body === this.body && (other.editing === null) === (this.editing === null);
  }
  toDOM(view: EditorView) {
    const block = document.createElement("div");
    block.className = this.body ? "cm-math-block cm-fold-body" : "cm-math-block";
    enterOnPress(block, view, mathEntry);
    const result = renderTex(this.tex, true);
    const memory = this.editing === null ? null : view.plugin(mathMemory);
    if ("html" in result) {
      memory?.drawn.set(this.editing!, result.html);
      block.append(texElement(result.html));
      return block;
    }
    const last = memory?.drawn.get(this.editing!);
    if (last) block.append(texElement(last), editNote(result.error));
    else block.append(failState("수식을 읽지 못했습니다", result.error));
    return block;
  }
  get estimatedHeight() {
    return 16 + 44;
  }
  ignoreEvent() {
    return true;
  }
}

/** 그림을 누르면 커서가 갈 자리: 첫 내용 줄(여는 줄 다음 줄)의 끝. 한 줄짜리 블록은 닫는 `$$`의 바로 앞. */
function mathEntry(state: EditorState, pos: number): number | null {
  const block = state.field(mathField).blocks.find((b) => pos >= b.from && pos <= b.to);
  if (!block) return null;
  return block.oneLine ? block.closeFrom : state.doc.line(state.doc.lineAt(block.from).number + 1).to;
}

/** 그 줄이 든, 커서가 밖이면 원문이 그림으로 가려지는 수식 블록(그릴 글자가 있는 것)의 첫 줄·끝 줄. 한 줄짜리는 첫 줄이 곧 끝 줄이다. */
function drawnBlockAt(state: EditorState, n: number): { first: number; last: number } | null {
  const pos = state.doc.line(n).from;
  const block = state.field(mathField, false)?.blocks.find((b) => b.tex.trim() && pos >= b.from && pos <= b.to);
  return block ? { first: state.doc.lineAt(block.from).number, last: state.doc.lineAt(block.to).number } : null;
}

/** 위 줄의 ↓는 여는 줄에, 아래 줄의 ↑는 닫는 줄에 커서를 놓는다(표·그림 줄의 키와 같다). 기본 키보다 먼저 둔다. */
export const mathKeys = keymap.of([
  { key: "ArrowUp", run: enterHidden(false, drawnBlockAt) },
  { key: "ArrowDown", run: enterHidden(true, drawnBlockAt) },
]);

/** 수식의 편집기 확장: 수식 모으기와, 고치는 동안 블록마다 마지막으로 그려진 수식. 접는 글 다음에 둔다. */
export const mathSupport = [mathField, mathMemory];
