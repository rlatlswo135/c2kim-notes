import { syntaxTree } from "@codemirror/language";
import { StateField, type EditorState } from "@codemirror/state";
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
