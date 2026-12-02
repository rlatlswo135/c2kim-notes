import { syntaxTree } from "@codemirror/language";
import { EditorState, StateField, type Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import type { SyntaxNodeRef } from "@lezer/common";
import { isMac } from "../platform";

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
  eq() {
    return true;
  }
  toDOM() {
    const gap = document.createElement("div");
    gap.className = "cm-code-gap";
    gap.setAttribute("aria-hidden", "true");
    return gap;
  }
  get estimatedHeight() {
    return 8;
  }
}
const codeGapAbove = Decoration.widget({ widget: new CodeGapWidget(), block: true, side: -1 });
const codeGapBelow = Decoration.widget({ widget: new CodeGapWidget(), block: true, side: 1 });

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
  const onActiveLine = (pos: number) => active.has(lineNo(pos));
  const lineStart = (pos: number) => doc.lineAt(pos).from;
  const afterSpace = (pos: number) => (doc.sliceString(pos, pos + 1) === " " ? pos + 1 : pos);
  /** 원문 기호: 커서 줄이면 보조 글자색으로 보이고, 아니면 숨긴다. */
  const symbol = (from: number, to: number) => {
    if (from < to) deco.push((onActiveLine(from) ? markVisible : hidden).range(from, to));
  };
  /** 코드블록 안의 커서 줄에는 띠를 깔지 않는다. */
  const noBand = new Set<number>();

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
        case "QuoteMark":
          deco.push(lineClass("cm-quote").range(lineStart(node.from)));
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
          // 이미지는 이 스토리에서 원문 그대로 둔다(그 안의 링크 기호도).
          return false;
      }
    },
  });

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

  function fencedCode(block: SyntaxNodeRef) {
    const first = lineNo(block.from);
    const last = lineNo(block.to);
    let cursorInside = false;
    for (let n = first; n <= last; n++) if (active.has(n)) cursorInside = true;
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
        deco.push(codeGapAbove.range(doc.line(n).from));
      }
      if (n === bottom) {
        cls.push("cm-code-last");
        deco.push(codeGapBelow.range(doc.line(n).to));
      }
      deco.push(lineClass(cls.join(" ")).range(doc.line(n).from));
    }
  }

  for (const n of active) {
    if (!noBand.has(n)) deco.push(lineClass("cm-cursor-line").range(doc.line(n).from));
  }
  return Decoration.set(deco, true);
}

export const livePreview = StateField.define<DecorationSet>({
  create: buildDecorations,
  update(value, tr) {
    if (tr.docChanged || tr.selection || syntaxTree(tr.state) !== syntaxTree(tr.startState)) {
      return buildDecorations(tr.state);
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});
