import { syntaxTree } from "@codemirror/language";
import { MapMode, StateEffect, type EditorState, type Text } from "@codemirror/state";
import { keymap, ViewPlugin, WidgetType, type EditorView, type ViewUpdate } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import type { MermaidConfig } from "mermaid";
import { colorHex } from "../settings/colors";
import { editNote, enterHidden, enterOnPress, failState } from "./figure";

/*
 * 다이어그램(S012): 문서 바로 아래(펴진 접는 글의 내용 포함)의 닫힌 코드 블록 가운데 언어 이름이 `mermaid`인 것. Mermaid는 크고 그리는 데 시간이 걸려
 * 처음 그릴 때 읽고(`import()`), 블록마다 결과를 한곳(편집기 플러그인)에 모은다: 다시 그리는 동안에는 그 블록의 앞 그림을 보인다.
 * 클래스 이름은 styles/editor.css와 맞춘다.
 */

/** 그 코드 블록이 다이어그램이면 여는 줄의 맨 앞부터 닫는 줄의 끝까지와 원문(여닫는 줄 사이). 아니면 null. */
export function diagramBlock(doc: Text, code: SyntaxNode): { from: number; to: number; source: string } | null {
  if (code.parent?.name !== "Document") return null;
  const info = code.getChild("CodeInfo");
  if (!info || doc.sliceString(info.from, info.to).toLowerCase() !== "mermaid") return null;
  const open = doc.lineAt(code.from);
  const close = doc.lineAt(code.to);
  const marks = code.getChildren("CodeMark");
  if (marks.length < 2 || doc.lineAt(marks[marks.length - 1].from).number === open.number) return null;
  return { from: open.from, to: close.to, source: doc.sliceString(Math.min(open.to + 1, close.from), Math.max(open.to + 1, close.from - 1)) };
}

/** 처음 그릴 때 자리만 잡고 아무것도 보이지 않는 시간(그림 줄의 읽는 중과 같다). */
const QUIET_MS = 500;
/** 이미 그려진 블록은 원문이 바뀐 뒤 이만큼 멈추면 다시 그린다(글자마다 그리면 입력이 끊긴다). */
const SETTLE_MS = 300;

type Result = { source: string; svg: string } | { source: string; error: string };

/** 블록 하나의 그림. 여는 줄의 맨 앞(변경에 따라 옮긴다)으로 찾는다. */
interface Slot {
  /** 그리려는 원문(가장 최근에 위젯이 바란 것). */
  wanted: string | null;
  /** 가장 최근에 끝난 그리기. 원문이 `wanted`와 다르면 다시 그리는 중이다. */
  result: Result | null;
  /** 이 블록에서 마지막으로 그려진 그림. 다시 그리는 동안과, 고치는 동안의 오류에서 보인다. */
  svg: string | null;
  /** 처음 그리기를 바란 때(그리는 중 표시가 나오기까지 잰다). */
  since: number;
  timer: number;
  listeners: Set<() => void>;
}

let mermaidLoad: Promise<typeof import("mermaid").default> | null = null;
let drawCount = 0;

/**
 * Mermaid로 그린다. 스크립트·링크를 막는 단계(`strict`)이고, 오류 그림을 문서에 넣지 않는다(`suppressErrorRendering`).
 * 색은 테마 변수의 계산된 색(`#rrggbb`), 글꼴은 본문 글꼴과 본문 크기의 0.875배다(design.md 색 대응).
 */
async function draw(view: EditorView, source: string): Promise<Result> {
  mermaidLoad ??= import("mermaid").then((m) => m.default);
  const mermaid = await mermaidLoad;
  mermaid.initialize(mermaidConfig(view));
  try {
    const { svg } = await mermaid.render(`c2k-diagram-${++drawCount}`, source);
    return { source, svg };
  } catch (e) {
    return { source, error: (e instanceof Error ? e.message : String(e)).split("\n")[0] };
  }
}

function mermaidConfig(view: EditorView): MermaidConfig {
  const color = (name: string) => colorHex(`var(${name})`, view.dom) ?? undefined;
  const node = color("--diagram-node");
  const nodeLine = color("--diagram-node-line");
  const text = color("--diagram-text");
  const accent = color("--diagram-accent");
  const surface = color("--color-surface");
  const border = color("--color-border");
  const style = getComputedStyle(view.dom);
  return {
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    theme: "base",
    fontFamily: style.fontFamily,
    themeVariables: {
      darkMode: !!surface && luminance(surface) < 0.5,
      fontFamily: style.fontFamily,
      fontSize: `${Math.round(parseFloat(style.fontSize) * 0.875)}px`,
      background: surface,
      primaryColor: node,
      mainBkg: node,
      primaryBorderColor: nodeLine,
      nodeBorder: nodeLine,
      lineColor: color("--diagram-line"),
      primaryTextColor: text,
      textColor: text,
      secondaryTextColor: text,
      tertiaryTextColor: text,
      secondaryColor: accent,
      noteBkgColor: accent,
      tertiaryColor: surface,
      clusterBkg: surface,
      clusterBorder: border,
      tertiaryBorderColor: border,
      edgeLabelBackground: surface,
    },
  };
}

/** `#rrggbb`의 밝기(0~1). */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 테마나 색·글꼴 설정이 바뀌었다(편집기가 보낸다). 그림의 색은 그릴 때 굳으므로 열린 그림을 모두 다시 그린다. */
export const themeChanged = StateEffect.define<null>();

/** 블록마다 그림을 그리고 기억하는 곳(편집기마다). 그리기는 한 번에 하나씩 한다(Mermaid의 그리기는 겹쳐 부르면 안 된다). */
class DiagramRenderer {
  private slots = new Map<number, Slot>();
  private queue: Promise<unknown> = Promise.resolve();
  private themeTimer = 0;
  private destroyed = false;

  constructor(private readonly view: EditorView) {}

  slot(at: number): Slot {
    let slot = this.slots.get(at);
    if (!slot) {
      slot = { wanted: null, result: null, svg: null, since: performance.now(), timer: 0, listeners: new Set() };
      this.slots.set(at, slot);
    }
    return slot;
  }

  /** 그 원문으로 그리기를 바란다. 처음이면 바로, 이미 그린 적이 있으면 원문이 0.3초 바뀌지 않을 때 그린다. */
  request(slot: Slot, source: string) {
    if (slot.wanted === source) return;
    slot.wanted = source;
    clearTimeout(slot.timer);
    if (slot.result?.source === source) return;
    slot.timer = window.setTimeout(() => this.run(slot, source), slot.result ? SETTLE_MS : 0);
  }

  private run(slot: Slot, source: string) {
    this.queue = this.queue.then(async () => {
      if (this.destroyed || slot.wanted !== source) return;
      const result = await draw(this.view, source);
      if (this.destroyed) return;
      slot.result = result;
      if ("svg" in result) slot.svg = result.svg;
      for (const run of slot.listeners) run();
      // 그림은 그린 뒤에야 높이가 정해진다: 다시 재야 그 아래 줄의 클릭이 어긋나지 않는다.
      this.view.requestMeasure();
    });
  }

  /**
   * 테마가 바뀌면 바꾸기가 0.3초 멈춘 뒤 모든 블록을 지금 원문으로 다시 그린다. 그동안 결과는 그대로라 앞 그림이 보인다(그리는 중 표시로 바뀌지 않는다).
   */
  private redrawAll() {
    clearTimeout(this.themeTimer);
    this.themeTimer = window.setTimeout(() => {
      for (const slot of this.slots.values()) {
        clearTimeout(slot.timer);
        if (slot.wanted !== null) this.run(slot, slot.wanted);
      }
    }, SETTLE_MS);
  }

  update(update: ViewUpdate) {
    if (update.transactions.some((tr) => tr.effects.some((e) => e.is(themeChanged)))) this.redrawAll();
    if (!update.docChanged) return;
    const moved = new Map<number, Slot>();
    for (const [at, slot] of this.slots) {
      const to = update.changes.mapPos(at, 1, MapMode.TrackDel);
      if (to !== null) moved.set(to, slot);
      else clearTimeout(slot.timer);
    }
    this.slots = moved;
  }

  destroy() {
    this.destroyed = true;
    clearTimeout(this.themeTimer);
    for (const slot of this.slots.values()) clearTimeout(slot.timer);
  }
}

/** 다이어그램을 그리는 곳(편집기 확장). */
export const diagramRenderer = ViewPlugin.fromClass(DiagramRenderer);

/**
 * 다이어그램의 그림. 커서가 블록 밖이면 원문 줄 전체를 대신하고, 안이면(`editing`) 닫는 줄 바로 아래에 놓인다. 두 상태에서 모양이 같다.
 * 가운데에 놓이고 글 기둥보다 넓으면 기둥 너비로 준다(editor.css). 다시 그리는 동안에는 그 블록의 앞 그림을 보인다.
 * 읽지 못하면: 고치는 동안이고 앞 그림이 있으면 앞 그림과 이유 한 줄, 아니면 오류 안내(커서가 밖이면 앞 그림을 잊는다).
 */
export class DiagramWidget extends WidgetType {
  constructor(
    readonly source: string,
    /** 펴진 접는 글의 내용 안이다(세로선이 이어지게 `cm-fold-body`를 붙인다). */
    readonly body: boolean,
    /** 여는 줄의 맨 앞(그 블록의 그림을 찾는다). */
    readonly at: number,
    readonly editing: boolean,
  ) {
    super();
  }
  eq(other: DiagramWidget) {
    return other.source === this.source && other.body === this.body && other.editing === this.editing;
  }
  toDOM(view: EditorView) {
    const block = document.createElement("div");
    block.className = this.body ? "cm-diagram-block cm-fold-body" : "cm-diagram-block";
    enterOnPress(block, view, diagramEntry);
    const renderer = view.plugin(diagramRenderer);
    if (!renderer) return block;
    const slot = renderer.slot(this.at);
    const show = () => this.show(block, slot);
    show();
    slot.listeners.add(show);
    stopListening.set(block, () => slot.listeners.delete(show));
    renderer.request(slot, this.source);
    return block;
  }
  private show(block: HTMLElement, slot: Slot) {
    const { result } = slot;
    block.removeAttribute("role");
    block.removeAttribute("aria-label");
    const picture = (svg: string, ...after: HTMLElement[]) => {
      block.innerHTML = svg;
      block.setAttribute("role", "img");
      block.setAttribute("aria-label", "다이어그램");
      block.append(...after);
    };
    if (!result) {
      block.replaceChildren(waitState(slot.since));
      return;
    }
    if (result.source !== this.source && slot.svg) picture(slot.svg);
    else if ("svg" in result) picture(result.svg);
    else if (this.editing && slot.svg) picture(slot.svg, editNote(result.error));
    else {
      if (!this.editing) slot.svg = null;
      block.replaceChildren(failState("다이어그램을 그리지 못했습니다", result.error));
    }
  }
  destroy(dom: HTMLElement) {
    stopListening.get(dom)?.();
  }
  get estimatedHeight() {
    return 16 + 160;
  }
  ignoreEvent() {
    return true;
  }
}

/** 그 줄이 든 다이어그램. */
function diagramAt(state: EditorState, n: number): { from: number; to: number; source: string } | null {
  const line = state.doc.line(n);
  let found: { from: number; to: number; source: string } | null = null;
  syntaxTree(state).iterate({
    from: line.from,
    to: line.to,
    enter(node) {
      if (found) return false;
      if (node.name === "FencedCode") {
        found = diagramBlock(state.doc, node.node);
        return false;
      }
      return node.name === "Document";
    },
  });
  return found;
}

/** 그림을 누르면 커서가 갈 자리: 첫 내용 줄(여는 줄 다음 줄)의 끝. 내용 줄이 없으면 여는 줄의 끝. */
function diagramEntry(state: EditorState, pos: number): number | null {
  const block = diagramAt(state, state.doc.lineAt(pos).number);
  if (!block) return null;
  const { doc } = state;
  const first = doc.lineAt(block.from).number + 1;
  return first < doc.lineAt(block.to).number ? doc.line(first).to : doc.lineAt(block.from).to;
}

function hiddenDiagramAt(state: EditorState, n: number): { first: number; last: number } | null {
  const block = diagramAt(state, n);
  return block ? { first: state.doc.lineAt(block.from).number, last: state.doc.lineAt(block.to).number } : null;
}

/** 위 줄의 ↓는 여는 줄에, 아래 줄의 ↑는 닫는 줄에 커서를 놓는다(표·그림 줄의 키와 같다). 기본 키보다 먼저 둔다. */
export const diagramKeys = keymap.of([
  { key: "ArrowUp", run: enterHidden(false, hiddenDiagramAt) },
  { key: "ArrowDown", run: enterHidden(true, hiddenDiagramAt) },
]);

const stopListening = new WeakMap<HTMLElement, () => void>();

/** 처음 그리는 동안: 0.5초까지는 한 줄 자리만, 그 뒤 기다림 점과 `다이어그램을 그리는 중`(그림 줄의 읽는 중과 같은 모양). */
function waitState(since: number): HTMLElement {
  const box = document.createElement("div");
  box.className = "cm-img-state is-wait";
  const dot = document.createElement("span");
  dot.className = "cm-img-dot";
  dot.setAttribute("aria-hidden", "true");
  const text = document.createElement("span");
  text.className = "cm-img-text";
  text.textContent = "다이어그램을 그리는 중";
  box.append(dot, text);
  const left = QUIET_MS - (performance.now() - since);
  if (left > 0) {
    box.classList.add("is-quiet");
    setTimeout(() => box.classList.remove("is-quiet"), left);
  }
  return box;
}

