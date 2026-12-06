import { syntaxTree } from "@codemirror/language";
import { StateField, type EditorState } from "@codemirror/state";

/*
 * 각주(S011): 글 안의 참조 `[^이름]`과, 줄의 맨 앞에서 `[^이름]: `으로 시작하는 설명 줄. 같은 이름의 설명 줄이 있는 참조만 각주이고,
 * 번호는 이름이 아니라 그 참조가 문서에 처음 나온 순서다(GitHub와 같다). 코드 블록·인라인 코드 안의 것은 각주가 아니다.
 * 파서에 각주 확장이 없어 `[^a]`는 주소 없는 링크로, 설명 줄 여럿은 한 문단으로 읽힌다. 그래서 글자의 모양으로 알아본다.
 */

export interface FootnoteRef {
  from: number;
  to: number;
  name: string;
  /** 보이는 번호. 설명 줄이 없으면 null(원문 그대로). */
  number: number | null;
}

export interface FootnoteDef {
  /** 줄의 맨 앞(`[^`)과, `[^이름]: ` 바로 뒤(설명 글이 시작하는 자리). */
  from: number;
  textFrom: number;
  to: number;
  name: string;
  /** 보이는 번호. 참조가 없거나 같은 이름의 둘째 설명 줄이면 null(원문 그대로). */
  number: number | null;
  /** 각주 묶음의 첫 줄: 위로 빈 줄을 건너뛰어 처음 만나는 글 줄이 (번호가 붙는) 설명 줄이 아니다. */
  first: boolean;
}

export interface Footnotes {
  /** 코드 밖의 참조 전부(설명 줄이 없는 것 포함), 문서 순서. */
  refs: FootnoteRef[];
  /** 코드 밖의 설명 줄 전부, 문서 순서. */
  defs: FootnoteDef[];
}

const DEF_LINE = /^\[\^([^\s\]]+)\]: /;
const REF = /\[\^([^\s\]]+)\]/g;

function readFootnotes(state: EditorState): Footnotes {
  const { doc } = state;
  const codeLines = new Set<number>();
  /** 인라인 코드와 주소가 있는 링크(`[^1](주소)`)의 범위: 그 안의 `[^이름]`은 참조가 아니다. */
  const skip: { from: number; to: number }[] = [];
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name === "FencedCode" || node.name === "CodeBlock") {
        const last = doc.lineAt(node.to).number;
        for (let n = doc.lineAt(node.from).number; n <= last; n++) codeLines.add(n);
        return false;
      }
      if (node.name === "InlineCode" || ((node.name === "Link" || node.name === "Image") && node.node.getChild("URL"))) {
        skip.push({ from: node.from, to: node.to });
        return false;
      }
    },
  });

  const refs: FootnoteRef[] = [];
  const defs: FootnoteDef[] = [];
  for (let n = 1; n <= doc.lines; n++) {
    if (codeLines.has(n)) continue;
    const line = doc.line(n);
    const def = DEF_LINE.exec(line.text);
    if (def) defs.push({ from: line.from, textFrom: line.from + def[0].length, to: line.to, name: def[1], number: null, first: false });
    for (const m of line.text.matchAll(REF)) {
      const from = line.from + m.index;
      const to = from + m[0].length;
      // 설명 줄의 앞머리, 이스케이프한 `\[`, 코드 안은 참조가 아니다.
      if ((def && m.index === 0) || line.text[m.index - 1] === "\\" || skip.some((s) => from >= s.from && to <= s.to)) continue;
      refs.push({ from, to, name: m[1], number: null });
    }
  }

  const firstDef = new Map<string, FootnoteDef>();
  for (const d of defs) if (!firstDef.has(d.name)) firstDef.set(d.name, d);
  const numbers = new Map<string, number>();
  for (const r of refs) {
    if (!firstDef.has(r.name)) continue;
    if (!numbers.has(r.name)) numbers.set(r.name, numbers.size + 1);
    r.number = numbers.get(r.name)!;
  }
  const shownLines = new Set<number>();
  for (const [name, d] of firstDef) {
    d.number = numbers.get(name) ?? null;
    if (d.number !== null) shownLines.add(doc.lineAt(d.from).number);
  }
  for (const d of defs) {
    if (d.number === null) continue;
    let above = doc.lineAt(d.from).number - 1;
    while (above >= 1 && !doc.line(above).text.trim()) above--;
    d.first = above < 1 || !shownLines.has(above);
  }
  return { refs, defs };
}

/** 문서의 각주. 문서나 구문 트리(코드의 범위)가 바뀌면 다시 모은다. */
export const footnoteField = StateField.define<Footnotes>({
  create: readFootnotes,
  update(notes, tr) {
    return tr.docChanged || syntaxTree(tr.state) !== syntaxTree(tr.startState) ? readFootnotes(tr.state) : notes;
  },
});
