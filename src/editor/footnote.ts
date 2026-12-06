import { syntaxTree } from "@codemirror/language";
import { StateField, type EditorState } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { tipPosition, TIP_DELAY_MS } from "../components/NameTip";
import { hasModKey } from "../platform";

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

/**
 * ⌘+클릭으로 오가기: 참조(번호든 커서 줄의 원문 `[^이름]`이든)에서는 설명 줄의 글 맨 앞으로, 설명 줄의 번호(원문 `[^이름]: `)에서는
 * 그 각주의 첫 참조 바로 뒤로 간다. 번호가 없는(원문 그대로인) 것은 아니다. 갈 곳이 없으면 null.
 */
export function footnoteJump(state: EditorState, pos: number): number | null {
  const notes = state.field(footnoteField, false);
  if (!notes) return null;
  const ref = notes.refs.find((r) => r.number !== null && pos >= r.from && pos <= r.to);
  if (ref) return notes.defs.find((d) => d.number === ref.number)?.textFrom ?? null;
  const def = notes.defs.find((d) => d.number !== null && pos >= d.from && pos < d.textFrom);
  return def ? (notes.refs.find((r) => r.number === def.number)?.to ?? null) : null;
}

/**
 * 각주 번호를 ⌘(Windows는 Ctrl)+클릭: 누르는 순간 가로채 편집기의 기본 동작(커서 하나 더 만들기)을 막고 그 자리로 커서를 옮긴다(그 줄이 보이게).
 * 그냥 클릭은 지금의 링크처럼 커서만 놓는다(가로채지 않는다).
 */
const footnoteClick = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (event.button !== 0 || !hasModKey(event) || !(event.target instanceof Element)) return false;
    const widget = event.target.closest<HTMLElement>(".cm-fn-ref, .cm-fn-num");
    const pos = widget ? view.posAtDOM(widget) : view.posAtCoords({ x: event.clientX, y: event.clientY });
    const to = pos === null ? null : footnoteJump(view.state, pos);
    if (to === null) return false;
    event.preventDefault();
    view.dispatch({ selection: { anchor: to }, scrollIntoView: true });
    view.focus();
    return true;
  },
});

/**
 * 미리 보기: 참조의 번호에 마우스를 0.5초 올리면 설명 글(설명 줄의 `[^이름]: ` 뒤 글자 그대로)을 말풍선으로 띄운다('전체 이름 표시'의 모양).
 * 마우스를 치우거나, 어디든 스크롤하거나, 글자를 치면 사라진다. 설명 글이 비어 있으면 띄우지 않는다. 말풍선은 테마 값을 받도록 앱 틀 안에 둔다.
 */
const footnoteTip = ViewPlugin.fromClass(
  class {
    timer = 0;
    tip: HTMLElement | null = null;
    constructor(readonly view: EditorView) {
      view.dom.addEventListener("mouseover", this.over);
      view.dom.addEventListener("mouseout", this.out);
      view.dom.addEventListener("keydown", this.hide, true);
      document.addEventListener("scroll", this.hide, true);
    }
    over = (e: MouseEvent) => {
      const ref = e.target instanceof Element ? e.target.closest<HTMLElement>(".cm-fn-ref") : null;
      if (!ref || this.tip) return;
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.show(ref), TIP_DELAY_MS);
    };
    out = (e: MouseEvent) => {
      const ref = e.target instanceof Element ? e.target.closest(".cm-fn-ref") : null;
      if (ref && e.relatedTarget instanceof Node && ref.contains(e.relatedTarget)) return;
      this.hide();
    };
    show(ref: HTMLElement) {
      const notes = this.view.state.field(footnoteField, false);
      const def = notes?.defs.find((d) => d.number !== null && String(d.number) === ref.textContent);
      const text = def ? this.view.state.sliceDoc(def.textFrom, def.to) : "";
      if (!ref.isConnected || !text.trim()) return;
      const tip = document.createElement("div");
      tip.className = "tip tip--note";
      tip.setAttribute("role", "tooltip");
      tip.textContent = text;
      tip.style.visibility = "hidden";
      (this.view.dom.closest(".app") ?? document.body).append(tip);
      const box = ref.getBoundingClientRect();
      const { top, left } = tipPosition(box, box.left, tip.offsetWidth, tip.offsetHeight);
      tip.style.top = `${top}px`;
      tip.style.left = `${left}px`;
      tip.style.visibility = "";
      this.tip = tip;
    }
    hide = () => {
      clearTimeout(this.timer);
      this.tip?.remove();
      this.tip = null;
    };
    update(update: ViewUpdate) {
      if (update.docChanged) this.hide();
    }
    destroy() {
      this.hide();
      this.view.dom.removeEventListener("mouseover", this.over);
      this.view.dom.removeEventListener("mouseout", this.out);
      this.view.dom.removeEventListener("keydown", this.hide, true);
      document.removeEventListener("scroll", this.hide, true);
    }
  },
);

/** 각주의 편집기 확장: 각주 모으기, ⌘+클릭으로 오가기, 미리 보기. */
export const footnotes = [footnoteField, footnoteClick, footnoteTip];
