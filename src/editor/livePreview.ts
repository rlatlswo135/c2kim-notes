import { syntaxTree } from "@codemirror/language";
import { EditorState, StateField, type Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import type { SyntaxNodeRef } from "@lezer/common";
import { blockIconElement, chevronElement, type BlockIconName } from "../components/blockIcons";
import { isMac } from "../platform";
import { DiagramWidget, diagramBlock } from "./diagram";
import { currentMatch, findField } from "./find";
import { foldBody, foldField, foldShown, titleCursor, toggleSpec, type Fold } from "./fold";
import { footnoteField } from "./footnote";
import { imageBlock, imageLine } from "./image";
import { blockEditing, InlineMathWidget, MathBlockWidget, mathField, type InlineMath, type MathBlock } from "./math";
import { rawTable, tableLines, tableWidget } from "./table";

const LINK_TITLE = isMac ? "⌘ 클릭으로 열기" : "Ctrl 클릭으로 열기";

/*
 * 라이브 프리뷰: 커서(또는 선택 영역)가 있는 줄은 원문 기호를 그대로 보이고, 그 밖의 줄은 기호를 숨겨 꾸며진 모습만 보인다.
 * 문서는 손대지 않고 꾸밈(decoration)만 얹는다. 줄을 통째로 가리는 꾸밈이 있어서 플러그인이 아니라 상태 필드로 둔다.
 * 클래스 이름은 styles/editor.css와 맞춘다.
 */

const hidden = Decoration.replace({});
/**
 * 줄 하나를 통째로 가린다(코드블록의 여닫는 줄). 옆 줄과 합쳐지지 않아 그 줄의 꾸밈이 남는다.
 * 위젯 없이 가리면 CodeMirror가 잴 DOM이 없어 그 줄 높이를 보통 줄 하나로 추정한 채 두고,
 * 그 아래 클릭이 다른 줄로 간다. 높이 0인 블록 위젯으로 가려 실제 높이를 재게 한다.
 */
class HiddenLineWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = "cm-hidden-line";
    el.setAttribute("aria-hidden", "true");
    return el;
  }
  get estimatedHeight() {
    return 0;
  }
}
const hiddenLine = Decoration.replace({ widget: new HiddenLineWidget(), block: true });
const markVisible = Decoration.mark({ class: "cm-md-mark" });
const listNumber = Decoration.mark({ class: "cm-li-num" });
const INLINE_STYLE: Record<string, Decoration> = {
  StrongEmphasis: Decoration.mark({ class: "cm-strong" }),
  Emphasis: Decoration.mark({ class: "cm-em" }),
  Strikethrough: Decoration.mark({ class: "cm-strike" }),
  InlineCode: Decoration.mark({ class: "cm-inline-code" }),
};
/** 링크 글자에 붙는 꾸밈. 주소는 ⌘/Ctrl+클릭으로 연다(links.ts). */
const linkText = (url: string) => Decoration.mark({ class: "cm-link", attributes: { "data-url": url, title: LINK_TITLE } });
const lineClass = (cls: string) => Decoration.line({ class: cls });
const foldHead = lineClass("cm-fold-head");
/** 원문이 드러난 `<summary>` 줄의 제목 글자. */
const foldRawTitle = Decoration.mark({ class: "cm-fold-raw-title" });
/** 고치는 동안 드러난 수식 블록의 원문 줄. */
const mathSource = lineClass("cm-math-src");

class BulletWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const dot = document.createElement("span");
    dot.className = "cm-li-mark";
    dot.setAttribute("aria-hidden", "true");
    return dot;
  }
}

/**
 * 코드블록 위아래의 간격. 줄에 바깥 여백(margin)을 주면 CodeMirror가 재는 줄 높이에 들어가지 않아
 * 클릭한 자리와 커서가 놓이는 줄이 어긋난다. 높이를 재는 블록 위젯으로 간격을 낸다.
 */
class CodeGapWidget extends WidgetType {
  /** `body`: 펴진 접는 글의 내용 안이다(세로선이 이어지게 `cm-fold-body`를 붙인다). */
  constructor(readonly body: boolean) {
    super();
  }
  eq(other: CodeGapWidget) {
    return other.body === this.body;
  }
  toDOM() {
    const gap = document.createElement("div");
    gap.className = this.body ? "cm-code-gap cm-fold-body" : "cm-code-gap";
    gap.setAttribute("aria-hidden", "true");
    return gap;
  }
  get estimatedHeight() {
    return 8;
  }
}
const codeGap = (body: boolean) => ({
  above: Decoration.widget({ widget: new CodeGapWidget(body), block: true, side: -1 }),
  below: Decoration.widget({ widget: new CodeGapWidget(body), block: true, side: 1 }),
});
const CODE_GAP = { plain: codeGap(false), body: codeGap(true) };

class HrWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const hr = document.createElement("span");
    hr.className = "cm-hr";
    hr.setAttribute("role", "separator");
    return hr;
  }
}

/** 콜아웃의 종류(GitHub의 다섯): 원문의 `[!NOTE]` → 이름표와 아이콘. */
const CALLOUT: Record<string, { label: string; icon: BlockIconName }> = {
  note: { label: "참고", icon: "note" },
  tip: { label: "팁", icon: "tip" },
  important: { label: "중요", icon: "important" },
  warning: { label: "주의", icon: "warning" },
  caution: { label: "경고", icon: "caution" },
};
const CALLOUT_LINE = /^\s*\[!(note|tip|important|warning|caution)\]\s*$/i;

/** 콜아웃 첫 줄의 `[!종류]` 자리에 서는 아이콘과 이름표. 아이콘은 줄의 왼쪽 홈에 선다(editor.css). */
class CalloutLabelWidget extends WidgetType {
  constructor(readonly kind: string) {
    super();
  }
  eq(other: CalloutLabelWidget) {
    return other.kind === this.kind;
  }
  toDOM() {
    const label = document.createElement("span");
    label.className = "cm-callout-label";
    label.append(blockIconElement(CALLOUT[this.kind].icon), CALLOUT[this.kind].label);
    return label;
  }
}

/** 체크 목록의 상자. 클릭하면 `[ ]` ↔ `[x]`를 바꾸고 커서는 옮기지 않는다. */
class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }
  eq(other: CheckboxWidget) {
    return other.checked === this.checked;
  }
  toDOM(view: EditorView) {
    const box = document.createElement("span");
    box.className = "cm-box";
    box.setAttribute("role", "checkbox");
    box.setAttribute("aria-checked", String(this.checked));
    box.addEventListener("mousedown", (e) => {
      e.preventDefault();
      toggleTask(view, view.posAtDOM(box));
    });
    return box;
  }
  ignoreEvent() {
    return true;
  }
}

/** 각주 참조(S011): 원문 `[^이름]` 대신 작은 번호(위첨자). 바로 앞 참조에 붙어 있으면 `is-next`(4px 띄움). 누르면 커서가 놓인다. */
class FootnoteRefWidget extends WidgetType {
  constructor(
    readonly number: number,
    readonly next: boolean,
  ) {
    super();
  }
  eq(other: FootnoteRefWidget) {
    return other.number === this.number && other.next === this.next;
  }
  toDOM() {
    const ref = document.createElement("span");
    ref.className = this.next ? "cm-fn-ref is-next" : "cm-fn-ref";
    ref.textContent = String(this.number);
    return ref;
  }
  ignoreEvent() {
    return false;
  }
}

/** 각주 설명 줄의 `[^이름]: ` 자리에 서는 번호(`1.`). 번호는 줄의 왼쪽 끝에 걸리고 글은 번호 칸 뒤에서 시작한다(editor.css). */
class FootnoteNumWidget extends WidgetType {
  constructor(readonly number: number) {
    super();
  }
  eq(other: FootnoteNumWidget) {
    return other.number === this.number;
  }
  toDOM() {
    const num = document.createElement("span");
    num.className = "cm-fn-num";
    num.textContent = `${this.number}.`;
    return num;
  }
  ignoreEvent() {
    return false;
  }
}

/** 제목이 없거나 빈 접는 글의 제목 자리. */
const FOLD_UNTITLED = "접는 글";

/**
 * 접는 글의 제목 줄(커서가 여는 줄·닫는 줄에 없을 때): 줄의 원문 대신 여닫기 단추와 제목 글자. 단추는 문서를 바꾸지 않고 접고 펴며(fold.ts)
 * 커서를 옮기지 않는다. 제목 글자를 누르면 커서가 원문의 제목 글자에 놓여 원문이 드러난다. 단추는 체크 상자처럼 Tab으로 서지 않는다.
 */
class FoldHeadWidget extends WidgetType {
  constructor(
    readonly title: string,
    readonly open: boolean,
  ) {
    super();
  }
  eq(other: FoldHeadWidget) {
    return other.title === this.title && other.open === this.open;
  }
  toDOM(view: EditorView) {
    const head = document.createElement("span");
    const name = this.title || FOLD_UNTITLED;
    const button = document.createElement("span");
    button.className = "cm-fold-btn";
    button.setAttribute("role", "button");
    button.setAttribute("aria-expanded", String(this.open));
    button.setAttribute("aria-label", `${name} ${this.open ? "접기" : "펴기"}`);
    button.append(chevronElement());
    button.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const spec = toggleSpec(view.state, view.posAtDOM(head));
      if (spec) view.dispatch(spec);
    });
    const title = document.createElement("span");
    title.className = this.title ? "cm-fold-title" : "cm-fold-title is-empty";
    title.textContent = name;
    title.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const at = document.caretRangeFromPoint?.(e.clientX, e.clientY);
      const offset = at && title.contains(at.startContainer) ? at.startOffset : null;
      view.dispatch({ selection: { anchor: titleCursor(view.state, view.posAtDOM(head), offset) } });
      view.focus();
    });
    head.append(button, title);
    return head;
  }
  ignoreEvent() {
    return true;
  }
}

/**
 * 수식(S012) 안의 글자는 다른 꾸밈을 받지 않는다. 수식 블록의 줄에서 시작하거나 그 안으로 걸친 꾸밈은 모두 버린다(줄 꾸밈·위젯 포함).
 * 글 안의 수식에 걸친 꾸밈도 버리되, 수식을 통째로 품는 글자 꾸밈(`**a $x$ b**`의 굵게)은 수식의 앞뒤로 잘라 남긴다.
 */
function clearMath(deco: Range<Decoration>[], inline: readonly InlineMath[], blocks: readonly MathBlock[]): Range<Decoration>[] {
  const cut = (r: Range<Decoration>, m: InlineMath): Range<Decoration>[] => {
    if (r.from === r.to) return r.from > m.from && r.from < m.to ? [] : [r];
    if (r.to <= m.from || r.from >= m.to) return [r];
    if (r.value.point || r.from > m.from || r.to < m.to) return [];
    const parts: Range<Decoration>[] = [];
    if (r.from < m.from) parts.push(r.value.range(r.from, m.from));
    if (m.to < r.to) parts.push(r.value.range(m.to, r.to));
    return parts;
  };
  return deco.flatMap((r) => {
    if (blocks.some((b) => (r.from >= b.from && r.from <= b.to) || (r.from < b.from && r.to > b.from))) return [];
    let parts = [r];
    for (const m of inline) parts = parts.flatMap((p) => cut(p, m));
    return parts;
  });
}

function toggleTask(view: EditorView, pos: number) {
  const ln = view.state.doc.lineAt(pos);
  const m = /\[([ xX])\]/.exec(ln.text.slice(pos - ln.from));
  if (!m) return;
  const at = pos + m.index + 1;
  view.dispatch({ changes: { from: at, to: at + 1, insert: m[1] === " " ? "x" : " " } });
}

/** 선택 영역이 걸친 모든 줄 번호. */
function activeLines(state: EditorState): Set<number> {
  const lines = new Set<number>();
  for (const r of state.selection.ranges) {
    const last = state.doc.lineAt(r.to).number;
    for (let n = state.doc.lineAt(r.from).number; n <= last; n++) lines.add(n);
  }
  return lines;
}

function buildDecorations(state: EditorState): DecorationSet {
  const { doc } = state;
  const active = activeLines(state);
  const deco: Range<Decoration>[] = [];
  const lineNo = (pos: number) => doc.lineAt(pos).number;
  /** 찾기의 지금 일치 때문에 원문으로 연 표의 줄. 커서 줄처럼 원문 기호를 숨기지 않는다(일치가 숨은 기호에 가리지 않게). */
  const foundLines = new Set<number>();
  const onActiveLine = (pos: number) => active.has(lineNo(pos)) || foundLines.has(lineNo(pos));
  const lineStart = (pos: number) => doc.lineAt(pos).from;
  const afterSpace = (pos: number) => (doc.sliceString(pos, pos + 1) === " " ? pos + 1 : pos);
  /** 원문 기호: 커서 줄이면 보조 글자색으로 보이고, 아니면 숨긴다. */
  const symbol = (from: number, to: number) => {
    if (from < to) deco.push((onActiveLine(from) ? markVisible : hidden).range(from, to));
  };
  /** 코드블록·콜아웃 안의 커서 줄에는 띠를 깔지 않는다. */
  const noBand = new Set<number>();
  /** 콜아웃인 인용 블록의 줄. 이 줄의 `>`에는 인용 꾸밈(`cm-quote`)을 붙이지 않는다. */
  const calloutLines = new Set<number>();
  const found = currentMatch(state);
  /** 찾기의 지금 일치가 그 안에 있는지(끝 포함). 있으면 가려진 원문(표·그림 줄·수식·다이어그램)을 보인다. */
  const hasFound = (from: number, to: number) => !!found && found.from >= from && found.from <= to;
  const math = state.field(mathField, false);
  // 지금 일치가 글 안의 수식 안이면 그 줄은 원문이다(커서 줄처럼 기호를 숨기지 않는다).
  for (const m of math?.inline ?? []) if (found && found.from >= m.from && found.from < m.to) foundLines.add(lineNo(m.from));
  const folds = state.field(foldField, false) ?? [];
  /** 펴진 접는 글의 내용. 그 줄과 그 사이의 블록 위젯(표·그림·간격)에 `cm-fold-body`를 붙인다. */
  const bodies = folds.flatMap((f) => {
    const body = foldBody(f);
    return f.open && body ? [body] : [];
  });
  const inBody = (pos: number) => bodies.some((b) => pos >= b.from && pos <= b.to);
  const gap = (pos: number) => (inBody(pos) ? CODE_GAP.body : CODE_GAP.plain);
  const notes = state.field(footnoteField, false);
  /** 번호가 붙는 각주 참조의 시작 자리 → 번호(표 위젯도 같은 번호로 그린다). */
  const noteNumbers = new Map((notes?.refs ?? []).flatMap((r) => (r.number === null ? [] : [[r.from, r.number] as const])));
  /** 표 위젯으로 바뀐 범위. 그 안의 각주 참조는 표 위젯이 그린다. */
  const tableRanges: { from: number; to: number }[] = [];

  syntaxTree(state).iterate({
    enter(node) {
      const heading = /^ATXHeading(\d)$/.exec(node.name);
      if (heading) {
        // 헤딩 5·6은 4와 같은 모양(본문 크기에 굵게).
        deco.push(lineClass(`cm-h${Math.min(+heading[1], 4)}`).range(lineStart(node.from)));
        return;
      }
      switch (node.name) {
        case "HeaderMark":
          // 여는 `#`은 뒤 공백까지, 닫는 `#`은 그것만.
          symbol(node.from, node.from === node.node.parent?.from ? afterSpace(node.to) : node.to);
          return;
        case "Blockquote":
          callout(node);
          return;
        case "QuoteMark":
          if (!calloutLines.has(lineNo(node.from))) deco.push(lineClass("cm-quote").range(lineStart(node.from)));
          symbol(node.from, afterSpace(node.to));
          return;
        case "ListMark":
          listMark(node);
          return;
        case "TaskMarker":
          if (onActiveLine(node.from)) symbol(node.from, node.to);
          return;
        case "HorizontalRule":
          deco.push(lineClass("cm-hr-line").range(lineStart(node.from)));
          if (onActiveLine(node.from)) symbol(node.from, node.to);
          else deco.push(Decoration.replace({ widget: new HrWidget() }).range(node.from, node.to));
          return;
        case "FencedCode":
          fencedCode(node);
          return false;
        case "Table":
          return table(node);
        case "StrongEmphasis":
        case "Emphasis":
        case "Strikethrough":
        case "InlineCode":
          deco.push(INLINE_STYLE[node.name].range(node.from, node.to));
          return;
        case "EmphasisMark":
        case "StrikethroughMark":
        case "CodeMark":
          symbol(node.from, node.to);
          return;
        case "Link":
          link(node);
          return;
        case "Image":
          // 그림 줄이 아닌 그림 문법(글 중간·목록·인용·표 안)은 원문 그대로 둔다(그 안의 링크 기호도).
          image(node);
          return false;
      }
    },
  });

  /**
   * 그림 줄(S010): 줄 아래에 그림 블록을 두고, 커서가 그 줄에 없으면 원문 줄을 높이 0으로 가린다. 있으면 `![`와 `](주소)`는 원문 기호 색,
   * 설명은 본문 글자색이다. 찾기의 지금 일치가 그 줄에 있어도 원문을 보인다(표와 같다).
   */
  function image(node: SyntaxNodeRef) {
    const line = imageLine(doc, node.node);
    if (!line) return;
    const n = lineNo(line.from);
    const byFind = !!found && found.from >= line.from && found.from <= line.to;
    if (byFind) foundLines.add(n);
    if (active.has(n) || byFind) {
      symbol(node.from, line.altFrom);
      symbol(line.altTo, node.to);
    } else deco.push(hiddenLine.range(line.from, line.to));
    deco.push(imageBlock(line.to, line.src, line.alt, inBody(line.from)));
  }

  /** `[글자](주소 "제목")`: 글자만 남기고 나머지는 기호로 다룬다. 주소가 없는 참조 링크는 그대로 둔다. */
  function link(node: SyntaxNodeRef) {
    const url = node.node.getChild("URL");
    const marks = node.node.getChildren("LinkMark");
    if (!url || marks.length < 2) return;
    const textFrom = marks[0].to;
    const textTo = marks[1].from;
    if (textFrom < textTo) deco.push(linkText(doc.sliceString(url.from, url.to)).range(textFrom, textTo));
    symbol(marks[0].from, marks[0].to);
    symbol(marks[1].from, node.to);
  }

  function listMark(mark: SyntaxNodeRef) {
    const item = mark.node.parent;
    deco.push(lineClass("cm-li").range(lineStart(mark.from)));
    if (item?.parent?.name === "OrderedList") {
      deco.push(listNumber.range(mark.from, mark.to));
      return;
    }
    if (onActiveLine(mark.from)) {
      symbol(mark.from, mark.to);
      return;
    }
    const task = item?.getChild("Task")?.getChild("TaskMarker");
    if (task && lineNo(task.from) === lineNo(mark.from)) {
      const checked = doc.sliceString(task.from + 1, task.to - 1) !== " ";
      deco.push(Decoration.replace({ widget: new CheckboxWidget(checked) }).range(mark.from, afterSpace(task.to)));
    } else {
      deco.push(Decoration.replace({ widget: new BulletWidget() }).range(mark.from, afterSpace(mark.to)));
    }
  }

  /**
   * 문서 바로 아래의 표: 커서가 표의 어느 줄에도 없으면 표 위젯으로 바꾸고(안은 보지 않는다), 있으면 원문에 세로선 색만 입힌다.
   * 노트 안 찾기의 지금 일치가 표 안이어도 원문으로 둔다(그래야 일치 표시가 보인다). 인용·목록 안의 표는 원문 그대로 둔다.
   */
  function table(node: SyntaxNodeRef) {
    if (node.node.parent?.name !== "Document") return;
    const { from, to } = tableLines(doc, node.node);
    const first = lineNo(from);
    const last = lineNo(to);
    const byFind = !!found && found.from >= from && found.from <= to;
    let open = byFind;
    for (let n = first; n <= last; n++) if (active.has(n)) open = true;
    if (open) {
      if (byFind) for (let n = first; n <= last; n++) foundLines.add(n);
      deco.push(...rawTable(doc, node.node));
      return;
    }
    tableRanges.push({ from, to });
    deco.push(tableWidget(doc, node.node, inBody(from), noteNumbers));
    return false;
  }

  /**
   * 첫 줄이 `> [!NOTE]`처럼 종류만 있는 인용 블록은 콜아웃이다: 줄마다 종류의 바탕(`cm-callout`), 첫 줄의 `[!종류]`는
   * 아이콘과 이름표(커서 줄이면 원문 기호), 위아래는 코드블록과 같은 간격 위젯. 종류를 모르면 보통 인용 그대로다.
   */
  function callout(quote: SyntaxNodeRef) {
    const first = lineNo(quote.from);
    if (calloutLines.has(first)) return;
    const mark = quote.node.getChild("QuoteMark");
    if (!mark || lineNo(mark.from) !== first) return;
    const head = doc.line(first);
    const textFrom = afterSpace(mark.to);
    const kind = CALLOUT_LINE.exec(doc.sliceString(textFrom, head.to))?.[1].toLowerCase();
    if (!kind) return;
    const last = lineNo(quote.to);
    for (let n = first; n <= last; n++) {
      calloutLines.add(n);
      if (active.has(n)) noBand.add(n);
      const cls = ["cm-callout"];
      if (n === first) cls.push("cm-callout-first");
      if (n === last) cls.push("cm-callout-last");
      deco.push(Decoration.line({ class: cls.join(" "), attributes: { "data-kind": kind } }).range(doc.line(n).from));
    }
    deco.push(gap(head.from).above.range(head.from), gap(head.from).below.range(doc.line(last).to));
    if (active.has(first)) deco.push(markVisible.range(textFrom, head.to));
    else deco.push(Decoration.replace({ widget: new CalloutLabelWidget(kind) }).range(textFrom, head.to));
  }

  /**
   * 코드블록. 언어 이름이 `mermaid`인 다이어그램(S012)은 커서가 블록 밖이면 원문 줄 전체를 그림 하나로 바꾸고, 안이면 코드블록 그대로에
   * 닫는 줄 바로 아래 그림을 둔다(그림 위 여백이 아래 간격을 대신한다).
   */
  function fencedCode(block: SyntaxNodeRef) {
    const first = lineNo(block.from);
    const last = lineNo(block.to);
    let cursorInside = false;
    for (let n = first; n <= last; n++) if (active.has(n)) cursorInside = true;
    const diagram = diagramBlock(doc, block.node);
    // 지금 일치가 다이어그램의 원문 안이면 커서가 있을 때처럼 원문을 보인다.
    if (diagram && hasFound(diagram.from, diagram.to)) cursorInside = true;
    if (diagram && !cursorInside) {
      deco.push(Decoration.replace({ widget: new DiagramWidget(diagram.source, inBody(diagram.from), diagram.from, false), block: true }).range(diagram.from, diagram.to));
      return;
    }
    const marks = block.node.getChildren("CodeMark");
    const closed = marks.length > 1 && lineNo(marks[marks.length - 1].from) > first;
    // 커서가 블록 밖이면 여닫는 ``` 줄을 가린다(안쪽 줄이 있을 때만).
    const hideFences = !cursorInside && last - first + 1 > (closed ? 2 : 1);
    let top = first;
    let bottom = last;
    if (hideFences) {
      const open = doc.line(first);
      deco.push(hiddenLine.range(open.from, open.to));
      top++;
      if (closed) {
        const close = doc.line(last);
        deco.push(hiddenLine.range(close.from, close.to));
        bottom--;
      }
    } else {
      // 여는 줄은 언어 이름까지 기호로 본다.
      deco.push(markVisible.range(doc.line(first).from, doc.line(first).to));
      if (closed) deco.push(markVisible.range(doc.line(last).from, doc.line(last).to));
    }
    for (let n = first; n <= last; n++) {
      if (cursorInside) noBand.add(n);
      if (n < top || n > bottom) continue;
      const cls = ["cm-code"];
      if (n === top) {
        cls.push("cm-code-first");
        deco.push(gap(doc.line(n).from).above.range(doc.line(n).from));
      }
      if (n === bottom) {
        cls.push("cm-code-last");
        if (!diagram) deco.push(gap(doc.line(n).from).below.range(doc.line(n).to));
      }
      deco.push(lineClass(cls.join(" ")).range(doc.line(n).from));
    }
    if (diagram) deco.push(Decoration.widget({ widget: new DiagramWidget(diagram.source, inBody(diagram.from), diagram.from, true), block: true, side: 1 }).range(diagram.to));
  }

  /**
   * 각주(S011): 커서가 그 줄에 없으면 참조는 작은 번호, 설명 줄은 `[^이름]: ` 자리에 번호가 붙은 줄(걸어 쓰기)이다. 커서 줄은 원문 기호 색.
   * 설명 줄의 글자색과 묶음 첫 줄의 선·위 간격은 커서가 와도 남는다(줄 높이가 바뀌지 않게). 번호가 없는 것은 원문 그대로다.
   */
  let prevRef = -1;
  for (const r of notes?.refs ?? []) {
    if (r.number === null || tableRanges.some((t) => r.from >= t.from && r.to <= t.to)) continue;
    if (onActiveLine(r.from)) deco.push(markVisible.range(r.from, r.to));
    else deco.push(Decoration.replace({ widget: new FootnoteRefWidget(r.number, r.from === prevRef) }).range(r.from, r.to));
    prevRef = r.to;
  }
  for (const d of notes?.defs ?? []) {
    if (d.number === null) continue;
    const raw = onActiveLine(d.from);
    const cls = ["cm-fn-def"];
    if (d.first) cls.push("cm-fn-def-first");
    if (!raw) cls.push("cm-fn-def-hang");
    deco.push(lineClass(cls.join(" ")).range(d.from));
    if (raw) deco.push(markVisible.range(d.from, d.textFrom));
    else deco.push(Decoration.replace({ widget: new FootnoteNumWidget(d.number) }).range(d.from, d.textFrom));
  }

  /**
   * 수식(S012): 글 안의 수식은 커서가 그 줄에 없으면 KaTeX의 수식, 있으면 원문(`$`는 원문 기호 색). 수식 블록은 커서가 블록의 어느 줄에도 없으면
   * 원문 줄 전체를 그림 하나로 바꾸고, 있으면 원문 줄(고정폭, `$$`는 원문 기호 색) 아래, 닫는 줄 바로 다음에 같은 그림을 둔다.
   * 그릴 글자가 없는 블록은 그림이 없다(커서가 밖이면 원문 그대로). 수식 안에서는 위에서 만든 꾸밈을 버린다.
   */
  if (math) {
    const cleared = clearMath(deco, math.inline, math.blocks);
    deco.length = 0;
    deco.push(...cleared);
    for (const m of math.inline) {
      if (onActiveLine(m.from)) deco.push(markVisible.range(m.from, m.from + 1), markVisible.range(m.to - 1, m.to));
      else deco.push(Decoration.replace({ widget: new InlineMathWidget(m.tex, doc.sliceString(m.from, m.to)) }).range(m.from, m.to));
    }
    for (const b of math.blocks) {
      const drawn = !!b.tex.trim();
      if (!blockEditing(state, b.from, b.to) && !hasFound(b.from, b.to)) {
        if (drawn) deco.push(Decoration.replace({ widget: new MathBlockWidget(b.tex, inBody(b.from)), block: true }).range(b.from, b.to));
        continue;
      }
      for (let n = lineNo(b.from); n <= lineNo(b.to); n++) deco.push(mathSource.range(doc.line(n).from));
      deco.push(markVisible.range(b.from, b.openTo), markVisible.range(b.closeFrom, b.oneLine ? b.closeFrom + 2 : b.to));
      if (drawn) deco.push(Decoration.widget({ widget: new MathBlockWidget(b.tex, inBody(b.from), b.from), block: true, side: 1 }).range(b.to));
    }
  }

  for (const n of active) {
    if (!noBand.has(n)) deco.push(lineClass("cm-cursor-line").range(doc.line(n).from));
  }

  /** 접는 글이 대신 그리는 범위. 위에서 만든 꾸밈 가운데 여기서 시작하는 것은 버린다(접힌 표·그림·코드의 바탕·간격이 남지 않게). */
  const covered: { from: number; to: number }[] = [];
  const foldDeco: Range<Decoration>[] = [];
  const cover = (from: number, to: number, decoration: Decoration) => {
    covered.push({ from, to });
    foldDeco.push(decoration.range(from, to));
  };
  const raw = (from: number, to: number) => {
    if (from < to) foldDeco.push(markVisible.range(from, to));
  };

  /**
   * 접는 글(S011): 커서가 여는 줄(`<details>`·`<summary>` 줄)이나 닫는 줄에 없으면 여는 줄은 제목 줄 하나(단추와 제목)로, 닫는 줄은 가린다.
   * 있으면 그 줄들은 원문이다(태그는 원문 기호 색, 제목 글자는 굵게). 접혀 있으면 내용은 어느 때나 가린다. 펴져 있으면 내용의 줄마다 `cm-fold-body`.
   */
  function fold(f: Fold) {
    const open = doc.lineAt(f.from);
    const close = doc.lineAt(f.closeFrom);
    const headLine = lineNo(f.headFrom);
    const shown = foldShown(state, f);
    const body = foldBody(f);
    if (body && !f.open) cover(body.from, shown ? body.to : close.to, hiddenLine);
    else if (!shown) cover(close.from, close.to, hiddenLine);
    if (body && f.open) {
      for (let n = lineNo(body.from); n <= lineNo(body.to); n++) foldDeco.push(lineClass("cm-fold-body").range(doc.line(n).from));
    }
    if (shown) {
      if (open.number !== headLine) raw(open.from, open.to);
      if (f.summary) {
        raw(f.headFrom, f.summary.from);
        if (f.summary.from < f.summary.to) foldDeco.push(foldRawTitle.range(f.summary.from, f.summary.to));
        raw(f.summary.to, f.headTo);
      } else raw(f.headFrom, f.headTo);
      raw(close.from, close.to);
      return;
    }
    if (open.number !== headLine) cover(open.from, open.to, hiddenLine);
    foldDeco.push(foldHead.range(f.headFrom));
    cover(f.headFrom, f.headTo, Decoration.replace({ widget: new FoldHeadWidget(f.title, f.open) }));
  }
  for (const f of folds) fold(f);

  const kept = deco.filter((r) => !covered.some((c) => r.from >= c.from && r.from <= c.to));
  return Decoration.set([...kept, ...foldDeco], true);
}

export const livePreview = StateField.define<DecorationSet>({
  create: buildDecorations,
  update(value, tr) {
    // 찾기의 지금 일치가 바뀌면 표의 모습이 따라 바뀐다(커서는 그대로다). 접는 글을 접고 펴는 것은 문서 밖의 상태다.
    const findMoved = tr.state.field(findField, false) !== tr.startState.field(findField, false);
    const foldMoved = tr.state.field(foldField, false) !== tr.startState.field(foldField, false);
    // 수식은 문서·선택·구문 트리·접는 글이 바뀔 때만 다시 모이므로 따로 보지 않는다.
    if (tr.docChanged || tr.selection || findMoved || foldMoved || syntaxTree(tr.state) !== syntaxTree(tr.startState)) {
      return buildDecorations(tr.state);
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});
