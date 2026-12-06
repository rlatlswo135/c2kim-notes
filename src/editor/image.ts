import { syntaxTree } from "@codemirror/language";
import { Facet, type EditorState, type Range, type Text } from "@codemirror/state";
import { Decoration, EditorView, keymap, ViewPlugin, WidgetType } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { blockIconElement } from "../components/blockIcons";
import type { ImageFailKind } from "./imageInsert";

/*
 * 본문의 그림 줄(S010): 한 줄에 그림 문법 하나만 있으면(문서 바로 아래 문단의 줄) 그 줄 바로 아래에 그림 블록을 둔다.
 * 커서가 그 줄에 없으면 원문 줄은 높이 0으로 가린다. 그림 블록의 꾸밈은 두 상태에서 같아(같은 자리·같은 위젯) 커서가 드나들어도
 * 블록이 다시 만들어지지 않고, 움직이는 높이는 원문 한 줄뿐이다(design.md 화면 2). 클래스 이름은 styles/editor.css와 맞춘다.
 */

/** 편집기가 그림을 읽고 넣는 곳. 노트 하나에 편집기 하나라 열 때의 노트 경로를 쓴다(옮긴 뒤에는 다음에 열 때 새 자리로 푼다). */
export interface ImageSource {
  /** 열린 노트의 노트 폴더 기준 경로(`개발/표와 그림.md`). 상대 경로의 그림을 이 노트의 폴더 기준으로 푼다. */
  notePath: string;
  /** 노트 폴더 기준 경로(앞의 `/` 없이)의 그림. */
  read: (path: string) => Promise<Blob>;
  /** 그림을 저장하고 노트에 적을 경로를 돌려준다(`NoteStore.saveImage`). */
  save: (bytes: Uint8Array) => Promise<string>;
  /** 파일 고르기 창으로 골라 저장한 경로. 취소하면 null(`NoteStore.pickImage`). */
  pick: () => Promise<string | null>;
  /** 넣지 못했다(알림). */
  onFail: (kind: ImageFailKind) => void;
}

export const imageSource = Facet.define<ImageSource, ImageSource | null>({ combine: (values) => values[0] ?? null });

/** 적힌 주소를 읽을 곳으로: 웹 주소, 노트 폴더 기준 경로. 노트 폴더 밖이나 그 밖의 주소(`file:` 등)는 null. */
export function resolveImage(notePath: string, src: string): { web: string } | { path: string } | null {
  let raw = src.trim();
  if (raw.startsWith("<") && raw.endsWith(">")) raw = raw.slice(1, -1);
  if (/^https?:\/\//i.test(raw)) return { web: raw };
  if (!raw || /^[a-z][a-z0-9+.-]*:/i.test(raw)) return null;
  try {
    raw = decodeURI(raw);
  } catch {
    return null;
  }
  const parts = raw.startsWith("/") ? [] : notePath.split("/").slice(0, -1);
  for (const part of raw.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.length ? { path: parts.join("/") } : null;
}

type Entry =
  | { status: "wait"; since: number }
  | { status: "ok"; url: string; width: number; height: number }
  | { status: "fail" };

/** 읽는 중에 자리만 잡고 아무것도 보이지 않는 시간(design.md 화면 3). */
const QUIET_MS = 500;

/**
 * 그림을 읽고 결과를 주소별로 기억한다(편집기마다). 블록을 다시 만들어도 한 번 읽은 그림은 자리 표시 없이 그 크기로 바로 그린다.
 * 노트 폴더의 그림은 저장소 통로로 읽어 이 편집기 안의 주소(`blob:`)로 쓰고, 편집기가 닫히면 버린다.
 */
class ImageLoader {
  private entries = new Map<string, Entry>();
  private listeners = new Map<string, Set<() => void>>();
  private urls: string[] = [];
  private destroyed = false;

  constructor(private readonly view: EditorView) {}

  get(src: string): Entry {
    let entry = this.entries.get(src);
    if (!entry) {
      entry = { status: "wait", since: performance.now() };
      this.entries.set(src, entry);
      void this.load(src);
    }
    return entry;
  }

  /** 결과가 나오면 `run`을 부른다. 돌려준 함수로 그만 듣는다. */
  listen(src: string, run: () => void): () => void {
    const set = this.listeners.get(src) ?? new Set();
    this.listeners.set(src, set);
    set.add(run);
    return () => set.delete(run);
  }

  private async load(src: string) {
    const source = this.view.state.facet(imageSource);
    const target = source && resolveImage(source.notePath, src);
    let entry: Entry = { status: "fail" };
    try {
      if (target && "web" in target) entry = await probe(target.web);
      else if (target) {
        const blob = await source.read(target.path);
        // 읽는 사이 편집기가 닫혔으면 주소를 만들지 않는다(버릴 곳이 없다).
        if (this.destroyed) return;
        const url = URL.createObjectURL(blob);
        this.urls.push(url);
        entry = await probe(url);
      }
    } catch {
      // 읽지 못했다.
    }
    if (this.destroyed) return;
    this.entries.set(src, entry);
    for (const run of this.listeners.get(src) ?? []) run();
    // 그림은 읽은 뒤에야 높이가 정해진다: 다시 재야 그 아래 줄의 클릭이 어긋나지 않는다.
    this.view.requestMeasure();
  }

  destroy() {
    this.destroyed = true;
    for (const url of this.urls) URL.revokeObjectURL(url);
  }
}

/** 그림으로 그려지는지와 원래 크기. */
function probe(url: string): Promise<Entry> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img.naturalWidth ? { status: "ok", url, width: img.naturalWidth, height: img.naturalHeight } : { status: "fail" });
    img.onerror = () => resolve({ status: "fail" });
    img.src = url;
  });
}

/** 그림을 읽는 곳(편집기 확장). `imageSource`와 함께 넣는다. */
export const imageLoader = ViewPlugin.fromClass(ImageLoader);

/** 그림 줄 아래의 블록. 같은 주소·설명이면 같은 블록이다. */
class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
    /** 펴진 접는 글의 내용 안이다(세로선이 이어지게 `cm-fold-body`를 붙인다). */
    readonly body: boolean,
  ) {
    super();
  }
  eq(other: ImageWidget) {
    return other.src === this.src && other.alt === this.alt && other.body === this.body;
  }
  toDOM(view: EditorView) {
    const block = document.createElement("div");
    block.className = this.body ? "cm-img-block cm-fold-body" : "cm-img-block";
    const loader = view.plugin(imageLoader);
    const draw = () => {
      const entry = loader?.get(this.src) ?? { status: "fail" };
      block.replaceChildren(this.content(entry));
      if (entry.status === "wait") {
        const left = QUIET_MS - (performance.now() - entry.since);
        if (left > 0) setTimeout(() => block.firstElementChild?.classList.remove("is-quiet"), left);
      }
    };
    draw();
    const stop = loader?.listen(this.src, draw);
    stopListening.set(block, () => stop?.());
    // 누르면 커서가 그 줄의 끝에 놓여 원문 줄이 나타난다(그림은 그대로 남는다). 링크처럼 열지 않는다.
    block.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      view.dispatch({ selection: { anchor: Math.min(view.posAtDOM(block), view.state.doc.length) } });
      view.focus();
    });
    return block;
  }
  private content(entry: Entry): HTMLElement {
    const box = document.createElement("div");
    box.className = "cm-img";
    if (entry.status === "ok") {
      const img = document.createElement("img");
      img.src = entry.url;
      img.width = entry.width;
      img.height = entry.height;
      // 비어 있으면 화면 낭독기가 그림을 건너뛴다.
      img.alt = this.alt || "그림";
      img.draggable = false;
      box.append(img);
      return box;
    }
    const text = document.createElement("span");
    text.className = "cm-img-text";
    if (entry.status === "wait") {
      box.className = "cm-img cm-img-state is-wait";
      if (performance.now() - entry.since < QUIET_MS) box.classList.add("is-quiet");
      const dot = document.createElement("span");
      dot.className = "cm-img-dot";
      dot.setAttribute("aria-hidden", "true");
      text.textContent = "그림을 읽는 중";
      box.append(dot, text);
    } else {
      box.className = "cm-img cm-img-state is-fail";
      const title = document.createElement("span");
      title.className = "cm-img-title";
      title.textContent = "그림을 불러오지 못했습니다";
      const src = document.createElement("span");
      src.className = "cm-img-src";
      src.textContent = this.src;
      text.append(title, src);
      box.append(blockIconElement("imageOff"), text);
    }
    return box;
  }
  destroy(dom: HTMLElement) {
    stopListening.get(dom)?.();
  }
  get estimatedHeight() {
    return 16 + 28;
  }
  ignoreEvent() {
    return true;
  }
}

const stopListening = new WeakMap<HTMLElement, () => void>();

/** 그림 줄이면 그 줄의 범위와 주소·설명. 문서 바로 아래 문단 안에서 그 줄에 그림 문법 하나만 있을 때다(목록·인용·표 안은 아니다). */
export function imageLine(doc: Text, node: SyntaxNode): { from: number; to: number; src: string; alt: string; altFrom: number; altTo: number } | null {
  const paragraph = node.parent;
  if (paragraph?.name !== "Paragraph" || paragraph.parent?.name !== "Document") return null;
  const line = doc.lineAt(node.from);
  if (node.to > line.to || line.text.trim() !== doc.sliceString(node.from, node.to)) return null;
  const marks = node.getChildren("LinkMark");
  const url = node.getChild("URL");
  if (marks.length < 2) return null;
  const altFrom = marks[0].to;
  const altTo = marks[1].from;
  return {
    from: line.from,
    to: line.to,
    src: url ? doc.sliceString(url.from, url.to) : "",
    alt: doc.sliceString(altFrom, altTo),
    altFrom,
    altTo,
  };
}

/** 그림 줄 아래의 그림 블록. 커서가 그 줄에 있든 없든 같은 꾸밈이다. `body`는 펴진 접는 글의 내용 안인지다. */
export function imageBlock(at: number, src: string, alt: string, body = false): Range<Decoration> {
  return Decoration.widget({ widget: new ImageWidget(src, alt, body), block: true, side: 1 }).range(at);
}

/** 그 줄(번호)이 그림 줄인지. */
function isImageLine(state: EditorState, n: number): boolean {
  const line = state.doc.line(n);
  let found = false;
  syntaxTree(state).iterate({
    from: line.from,
    to: line.to,
    enter(node) {
      if (found) return false;
      if (node.name === "Image") {
        found = !!imageLine(state.doc, node.node) && state.doc.lineAt(node.from).number === n;
        return false;
      }
    },
  });
  return found;
}

/**
 * ↑·↓로 위아래 줄에서 그림 줄에 들어오기: 커서가 없는 그림 줄은 높이 0으로 가려져 있어 편집기의 위아래 이동이 그 줄을 건너뛴다.
 * 바로 위(↑)·아래(↓) 줄이 그림 줄이고 기본 이동이 그 줄에 닿지 않으면 그 줄에 같은 칸 위치(줄이 짧으면 끝)로 커서를 놓는다.
 * 들어가면 원문 줄이 나타난다(design.md 접근성). 긴 줄이 여러 줄로 넘어간 안에서의 이동은 그대로 둔다(표의 `enterTable`과 같은 방식).
 */
function enterImage(forward: boolean) {
  return (view: EditorView) => {
    const { state } = view;
    const sel = state.selection;
    if (sel.ranges.length > 1 || !sel.main.empty) return false;
    const line = state.doc.lineAt(sel.main.head);
    const next = forward ? line.number + 1 : line.number - 1;
    if (next < 1 || next > state.doc.lines || !isImageLine(state, next)) return false;
    const moved = state.doc.lineAt(view.moveVertically(sel.main, forward).head).number;
    if (moved === line.number || moved === next) return false;
    const target = state.doc.line(next);
    const pos = target.from + Math.min(sel.main.head - line.from, target.length);
    view.dispatch({ selection: { anchor: pos }, scrollIntoView: true, userEvent: "select" });
    return true;
  };
}

export const imageKeys = keymap.of([
  { key: "ArrowUp", run: enterImage(false) },
  { key: "ArrowDown", run: enterImage(true) },
]);
