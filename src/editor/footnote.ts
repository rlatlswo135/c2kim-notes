import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { ChangeSet, StateField, type EditorState, type TransactionSpec } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";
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
  /**
   * 코드 밖에서 쓰인 이름 전부: 참조·설명 줄에 더해 참조로 치지 않는 `[^이름]`(이스케이프한 것, 주소가 있는 링크 안의 것)도 든다.
   * ⌥⌘F가 새 이름을 정할 때 이미 있는 이름과 겹치지 않게 한다.
   */
  names: string[];
}

const DEF_LINE = /^\[\^([^\s\]]+)\]: /;
const REF = /\[\^([^\s\]]+)\]/g;

/** `[`가 `pos`에 있을 때 바로 앞의 역슬래시가 홀수 개면 이스케이프한 글자다. */
function escaped(text: string, pos: number): boolean {
  let n = 0;
  while (pos - n - 1 >= 0 && text[pos - n - 1] === "\\") n++;
  return n % 2 === 1;
}

/** `tree`는 다 읽은 구문 트리를 따로 넘길 때(⌥⌘F의 확인). */
function readFootnotes(state: EditorState, tree: Tree = syntaxTree(state)): Footnotes {
  const { doc } = state;
  const codeLines = new Set<number>();
  /** 인라인 코드와 주소가 있는 링크(`[^1](주소)`)의 범위: 그 안의 `[^이름]`은 참조가 아니다. 링크 안의 인라인 코드도 따로 든다(이름 세기에서 뺀다). */
  const skip: { from: number; to: number; code: boolean }[] = [];
  tree.iterate({
    enter(node) {
      if (node.name === "FencedCode" || node.name === "CodeBlock") {
        const last = doc.lineAt(node.to).number;
        for (let n = doc.lineAt(node.from).number; n <= last; n++) codeLines.add(n);
        return false;
      }
      if (node.name === "InlineCode") {
        skip.push({ from: node.from, to: node.to, code: true });
        return false;
      }
      if ((node.name === "Link" || node.name === "Image") && node.node.getChild("URL")) skip.push({ from: node.from, to: node.to, code: false });
    },
  });

  const refs: FootnoteRef[] = [];
  const defs: FootnoteDef[] = [];
  const names: string[] = [];
  for (let n = 1; n <= doc.lines; n++) {
    if (codeLines.has(n)) continue;
    const line = doc.line(n);
    const def = DEF_LINE.exec(line.text);
    if (def) defs.push({ from: line.from, textFrom: line.from + def[0].length, to: line.to, name: def[1], number: null, first: false });
    for (const m of line.text.matchAll(REF)) {
      const from = line.from + m.index;
      const to = from + m[0].length;
      const inCode = skip.some((s) => s.code && from >= s.from && to <= s.to);
      if (!inCode) names.push(m[1]);
      // 설명 줄의 앞머리, 이스케이프한 `\[`, 코드·주소가 있는 링크 안은 참조가 아니다.
      if ((def && m.index === 0) || escaped(line.text, m.index) || skip.some((s) => from >= s.from && to <= s.to)) continue;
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
  return { refs, defs, names };
}

/** 문서의 각주. 문서나 구문 트리(코드의 범위)가 바뀌면 다시 모은다. */
export const footnoteField = StateField.define<Footnotes>({
  create: (state) => readFootnotes(state),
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
  // 붙은 참조(`[^a][^b]`)의 경계에서는 그 자리에서 시작하는 뒤 참조다(번호 위젯의 자리는 그 참조의 시작이다). 그 참조에 번호가 없으면 가지 않는다.
  const ref = notes.refs.find((r) => r.from === pos) ?? notes.refs.find((r) => r.number !== null && pos > r.from && pos <= r.to);
  if (ref) return ref.number === null ? null : (notes.defs.find((d) => d.number === ref.number)?.textFrom ?? null);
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

/** 커서가 코드 안인지: 코드 블록의 줄(여닫는 줄 포함)이거나 인라인 코드의 안쪽. */
function inCode(state: EditorState, tree: Tree, pos: number): boolean {
  const line = state.doc.lineAt(pos).number;
  for (const side of [-1, 1] as const) {
    for (let node: SyntaxNode | null = tree.resolveInner(pos, side); node; node = node.parent) {
      if (node.name === "FencedCode" || node.name === "CodeBlock") {
        if (line >= state.doc.lineAt(node.from).number && line <= state.doc.lineAt(node.to).number) return true;
      } else if (node.name === "InlineCode" && pos > node.from && pos < node.to) return true;
    }
  }
  return false;
}

/**
 * ⌥⌘F(Windows·Linux는 Ctrl+Alt+F). 아무 일도 하지 않으면 null.
 * - 커서가 설명 줄에 있으면 새로 넣지 않고 그 각주의 첫 참조 바로 뒤로 돌아간다(그 설명 줄을 가리키는 참조가 없으면 아무 일도 없다).
 * - 커서가 코드 안이면 아무 일도 없다.
 * - 그 밖에는 선택의 뒤쪽 끝에 `[^n]`을 넣고(선택한 글자는 남는다) 문서 맨 아래에 설명 줄 `[^n]: `을 넣어 커서를 그 줄 끝에 둔다.
 *   n은 코드 밖 참조·설명 줄의 숫자 이름 가운데 가장 큰 수 + 1(없으면 1). 끝의 빈 줄들은 없는 것으로 보고 글이 있는 마지막 줄이 설명 줄이면
 *   바로 다음 줄에, 아니면 빈 줄 하나를 두고 넣는다. 새 설명 줄이 문서의 마지막 줄이 된다. 앞의 입력과 따로 묶어 ⌘Z 한 번에 함께 사라진다.
 */
export function insertFootnote(state: EditorState): TransactionSpec | null {
  // 지금 문서를 끝까지 읽은 구문으로 본다: 긴 노트에서 편집기가 아직 앞부분만 읽었으면 뒤쪽 코드 블록 안의 `[^99]`를 이름으로 세게 된다.
  // 0.2초 안에 끝까지 읽지 못하면 확인할 수 없으므로 아무 일도 하지 않는다(넣은 뒤의 확인과 같은 기준).
  const tree = ensureSyntaxTree(state, state.doc.length, 200);
  if (!tree) return null;
  const notes = readFootnotes(state, tree);
  const { head, to: at } = state.selection.main;
  if (inCode(state, tree, head) || inCode(state, tree, at)) return null;
  const { doc } = state;
  const def = notes.defs.find((d) => d.from === doc.lineAt(head).from);
  if (def) {
    // 그 설명 줄을 가리키는 참조(번호가 붙은 설명 줄일 때만)의 첫 것으로 돌아간다.
    const ref = def.number === null ? null : notes.refs.find((r) => r.number === def.number);
    return ref ? { selection: { anchor: ref.to }, scrollIntoView: true } : null;
  }
  const max = notes.names.reduce((m, n) => (/^\d+$/.test(n) && BigInt(n) > m ? BigInt(n) : m), 0n);
  const name = String(max + 1n);
  const ref = state.changes({ from: at, insert: `[^${name}]` });
  const after = ref.apply(doc);
  let last = after.lines;
  while (last > 1 && !after.line(last).text.trim()) last--;
  const end = after.line(last);
  const line = (DEF_LINE.test(end.text) ? "\n" : "\n\n") + `[^${name}]: `;
  const changes = ref.compose(ChangeSet.of({ from: end.to, to: after.length, insert: line }, after.length));
  // 넣은 참조와 설명 줄이 실제로 이어지는지 넣은 뒤의 문서로 확인한다: 바로 앞의 역슬래시(이스케이프), 닫히지 않은 코드 울타리(설명 줄이 코드가 된다) 등.
  const next = state.update({ changes }).state;
  const nextTree = ensureSyntaxTree(next, next.doc.length, 200);
  if (!nextTree) return null;
  const check = readFootnotes(next, nextTree);
  const linked = check.refs.some((r) => r.from === at && r.name === name && r.number !== null);
  if (!linked || !check.defs.some((d) => d.name === name && d.textFrom === changes.newLength && d.number !== null)) return null;
  return {
    changes,
    selection: { anchor: changes.newLength },
    scrollIntoView: true,
    annotations: isolateHistory.of("full"),
    userEvent: "input",
  };
}

/**
 * 단축키는 글자가 아니라 물리 키(`KeyF`)로 듣는다: macOS의 ⌥F는 글자 `ƒ`를 내고, 한글 입력 중의 키는 키 묶음에 오지 않는다.
 * 조합 중에 누르면 조합(입력기가 확정한다)이 끝난 뒤에 넣는다: 조합 중이던 글자가 사라지거나 `[^n]` 안에 끼지 않는다.
 * 조합 중의 키는 막지 않는다(입력기의 확정을 막지 않게).
 */
const footnoteKey = ViewPlugin.fromClass(
  class {
    pending = false;
    constructor(readonly view: EditorView) {
      view.dom.addEventListener("keydown", this.onKeyDown, true);
      view.dom.addEventListener("compositionend", this.later);
    }
    onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "KeyF" || !e.altKey || e.shiftKey || !hasModKey(e)) return;
      e.stopPropagation();
      if (e.isComposing || this.view.composing) {
        this.pending = true;
        this.later();
        return;
      }
      e.preventDefault();
      this.run();
    };
    later = () => {
      if (this.pending) window.setTimeout(() => this.flush());
    };
    flush() {
      if (!this.pending || this.view.composing) return;
      this.pending = false;
      this.run();
    }
    run() {
      const spec = insertFootnote(this.view.state);
      if (spec) this.view.dispatch(spec);
    }
    update(update: ViewUpdate) {
      if (this.pending && !update.view.composing) this.later();
    }
    destroy() {
      this.view.dom.removeEventListener("keydown", this.onKeyDown, true);
      this.view.dom.removeEventListener("compositionend", this.later);
    }
  },
);

/** 각주의 편집기 확장: 각주 모으기, ⌘+클릭으로 오가기, 미리 보기, ⌥⌘F로 넣기. */
export const footnotes = [footnoteField, footnoteClick, footnoteTip, footnoteKey];
