import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { MapMode, StateEffect, StateField, type ChangeDesc, type EditorState, type Line } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { MAX_IMAGE_BYTES } from "../store/images";
import { errorKind } from "../store/types";
import { imageSource } from "./image";

/*
 * 그림 넣기(S010): 붙여넣기·끌어다 놓기·메뉴가 같은 길로 넣는다. 저장이 모두 끝난 뒤 성공한 것만 한 번에(되돌리기 한 번) 넣고,
 * 실패는 알림 하나로 알린다. 저장하는 사이의 편집은 기준 줄이 따라가고(상태 필드), 다른 노트로 바뀌었으면 넣지 않는다.
 */

/** 넣지 못한 까닭. 알림의 종류다(story.md 범위 6). */
export type ImageFailKind = "imageType" | "imageSize" | "imageSave";

/** 여러 실패가 섞이면 하나만 보인다: 저장 실패, 10MB 초과, 받지 않는 종류 순. */
const FAIL_ORDER: ImageFailKind[] = ["imageSave", "imageSize", "imageType"];

/**
 * 저장 하나의 결과: 노트에 적을 경로, 실패의 까닭, 또는 넣을 것 없음(고르기 취소).
 * `unreadable`은 파일의 내용을 얻지 못한 것이다(폴더, 읽을 수 없는 클립보드 파일): 붙여넣기는 이때 글자를 붙인다.
 */
export type SaveResult = string | { fail: ImageFailKind; unreadable?: true } | null;

/**
 * 받은 파일을 그대로 저장소 통로에 넘긴다. 종류·크기는 저장소가 가린다. 다만 한도를 넘는 파일은 통째로 읽기 전에 거른다
 * (저장소의 검사는 그대로 거친다). 내용을 읽을 수 없는 것은 받지 않는 종류다.
 */
export async function saveFile(view: EditorView, file: Blob): Promise<SaveResult> {
  const source = view.state.facet(imageSource);
  if (!source) return { fail: "imageSave" };
  if (file.size > MAX_IMAGE_BYTES) return { fail: "imageSize" };
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return { fail: "imageType", unreadable: true };
  }
  try {
    return await source.save(bytes);
  } catch (e) {
    return { fail: failKind(e) };
  }
}

/** 파일 고르기 창으로 골라 저장한다(메뉴의 `이미지`). 창을 취소하면 넣을 것이 없다. */
export async function pickImage(view: EditorView): Promise<SaveResult> {
  const source = view.state.facet(imageSource);
  if (!source) return { fail: "imageSave" };
  try {
    return await source.pick();
  } catch (e) {
    return { fail: failKind(e) };
  }
}

export function failKind(e: unknown): ImageFailKind {
  const kind = errorKind(e);
  return kind === "imageType" || kind === "imageSize" ? kind : "imageSave";
}

/**
 * 기다리는 넣기. `line`은 기준 줄의 맨 앞이다: 그 자리에 들어온 글의 뒤로 옮겨져, 기준 줄 앞에 줄바꿈이 든 글을 넣어도 기준 줄을 따라간다.
 * `paste`는 붙여넣기를 시작할 때의 선택 범위다(글자로 대신 붙일 곳). 그 범위를 지우거나 바꾸거나 그 안에 글을 넣으면 null이 되고
 * 그때는 글자도 붙이지 않는다(사용자가 그사이 고친 글을 덮지 않는다). 범위 밖의 편집은 따라간다.
 */
interface Pending {
  line: number;
  paste: { from: number; to: number } | null;
}

const addPending = StateEffect.define<{ id: number; pending: Pending }>();
const removePending = StateEffect.define<number>();

function mapPending({ line, paste }: Pending, changes: ChangeDesc): Pending {
  if (!paste) return { line: changes.mapPos(line, 1), paste };
  if (paste.from < paste.to) {
    let touched = false;
    changes.iterChangedRanges((fromA, toA) => {
      if (fromA < toA ? fromA < paste.to && toA > paste.from : fromA > paste.from && fromA < paste.to) touched = true;
    });
    if (touched) return { line: changes.mapPos(line, 1), paste: null };
  }
  const from = changes.mapPos(paste.from, 1, MapMode.TrackDel);
  const to = changes.mapPos(paste.to, -1, MapMode.TrackDel);
  return { line: changes.mapPos(line, 1), paste: from === null || to === null ? null : { from, to: Math.max(from, to) } };
}

/** 저장을 기다리는 넣기(`Pending`). 본문을 고치면 함께 옮겨진다. */
const pendingField = StateField.define<ReadonlyMap<number, Pending>>({
  create: () => new Map(),
  update(value, tr) {
    const effects = tr.effects.filter((e) => e.is(addPending) || e.is(removePending));
    if (!effects.length && !(tr.docChanged && value.size)) return value;
    const next = new Map(tr.docChanged ? [...value].map(([id, p]) => [id, mapPending(p, tr.changes)]) : value);
    for (const e of effects) {
      if (e.is(addPending)) next.set(e.value.id, e.value.pending);
      else if (e.is(removePending)) next.delete(e.value);
    }
    return next;
  },
});

let pendingSeq = 0;

/**
 * `pos`가 든 줄을 기준으로 저장들(`jobs`)이 끝나면 그림을 넣는다. 저장은 이미 시작된 것이다.
 * 고르기 창처럼 저장이 끝나기 전에 노트가 바뀌어도 파일은 남는다(본문에는 넣지 않는다).
 * `pastedText`(붙여넣기의 글자)가 있고 모든 파일의 내용을 얻지 못했으면(하나라도 읽었거나 크기·종류·저장에서 걸린 것이 섞이면 아니다:
 * 그때는 알림의 우선순위대로) 그림 대신 그 글자를 붙여넣기를 시작한 범위에 붙인다. 그사이 고른 다른 글은 덮지 않는다.
 */
export async function placeImages(view: EditorView, pos: number, jobs: Promise<SaveResult>[], pastedText?: string): Promise<void> {
  const id = ++pendingSeq;
  const { from, to } = view.state.selection.main;
  const pending = { line: view.state.doc.lineAt(pos).from, paste: pastedText ? { from, to } : null };
  view.dispatch({ effects: addPending.of({ id, pending }) });
  const results = await Promise.all(jobs);
  // 편집기가 닫혔으면(다른 노트로 바뀜) 넣지 않는다.
  if (!view.dom.isConnected) return;
  const now = view.state.field(pendingField).get(id);
  const paths = results.filter((r): r is string => typeof r === "string");
  const fails = new Set(results.flatMap((r) => (r && typeof r === "object" ? [r.fail] : [])));
  if (pastedText && results.every((r) => r && typeof r === "object" && r.unreadable)) {
    const range = now?.paste;
    // 편집기의 줄바꿈으로 맞춘 글(Finder의 여러 이름은 CRLF일 수 있다). 커서도 그 길이로 놓는다.
    const text = view.state.toText(pastedText);
    view.dispatch({
      effects: removePending.of(id),
      ...(range && {
        changes: { ...range, insert: text },
        selection: { anchor: range.from + text.length },
        scrollIntoView: true,
        userEvent: "input.paste",
      }),
    });
    return;
  }
  const insert = now && paths.length ? imageInsert(view.state, now.line, paths) : null;
  view.dispatch({
    effects: removePending.of(id),
    ...(insert && {
      changes: insert.changes,
      selection: { anchor: insert.cursor },
      scrollIntoView: true,
      annotations: isolateHistory.of("full"),
      userEvent: "input.paste",
    }),
  });
  const fail = FAIL_ORDER.find((kind) => fails.has(kind));
  if (fail) view.state.facet(imageSource)?.onFail(fail);
}

/**
 * 그림을 덩어리 아래로 넣어야 하는 블록: 목록·인용(콜아웃 포함)·표·코드 블록, 밑줄형 제목. 그 사이나 바로 아래에 붙은 그림 문법은
 * 그 덩어리 안의 글이 된다(밑줄형 제목은 제목 줄과 밑줄 사이에 넣으면 그림이 제목이 된다).
 */
const BLOCKS = new Set(["BulletList", "OrderedList", "Blockquote", "Table", "FencedCode", "CodeBlock", "SetextHeading1", "SetextHeading2"]);
/** 그 아래 빈 줄에 넣어도 그 덩어리의 글이 되지 않는 것. */
const NO_LAZY = new Set(["SetextHeading1", "SetextHeading2"]);

/** 그 줄이 든 문서 바로 아래의 덩어리(BLOCKS). 없으면 null. */
export function blockAt(state: EditorState, line: Line): SyntaxNode | null {
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(line.from, 1); node; node = node.parent) {
    if (node.parent?.name !== "Document") continue;
    return BLOCKS.has(node.name) && node.from <= line.to && node.to >= line.from ? node : null;
  }
  return null;
}

/**
 * 그림이 들어갈 덩어리: 기준 줄이 덩어리에 속하면 그 덩어리. 기준 줄이 비어 있고 바로 위 줄이 덩어리의 줄이어도 그 덩어리다
 * (그 빈 줄에 넣으면 그림이 위 덩어리에 붙는다). 그 밖에는 null.
 */
export function targetBlock(state: EditorState, line: Line): SyntaxNode | null {
  const own = blockAt(state, line);
  if (own || line.text.trim() || line.number === 1) return own;
  const above = state.doc.line(line.number - 1);
  const block = above.text.trim() ? blockAt(state, above) : null;
  return block && !NO_LAZY.has(block.name) ? block : null;
}

/** 닫히지 않은 코드 블록(```로 열고 닫지 않음)이면 닫는 줄. 그대로 아래에 넣으면 그림이 코드 안의 글이 된다. */
function closingFence(state: EditorState, block: SyntaxNode): string {
  if (block.name !== "FencedCode") return "";
  const marks = block.getChildren("CodeMark");
  const { doc } = state;
  const closed = marks.length > 1 && doc.lineAt(marks[marks.length - 1].from).number > doc.lineAt(block.from).number;
  return closed || !marks.length ? "" : `\n${doc.sliceString(marks[0].from, marks[0].to)}`;
}

/**
 * 그림 줄들을 넣는 바꿈과 넣은 뒤의 커서(story.md 범위 4). 기준 줄이 비어 있으면 그 줄에, 글자가 있으면 바로 아래에 새 줄로,
 * 덩어리면 그 마지막 줄 아래에 빈 줄 하나를 두고 넣는다. 커서는 그림 줄의 다음 줄 맨 앞(없으면 새 줄을 만든다).
 */
export function imageInsert(state: EditorState, pos: number, paths: string[]) {
  const { doc } = state;
  const line = doc.lineAt(pos);
  const images = paths.map((p) => `![](${p})`).join("\n");
  const block = targetBlock(state, line);
  let from: number;
  let to: number;
  let text: string;
  if (block) {
    from = to = doc.lineAt(block.to).to;
    text = `${closingFence(state, block)}\n\n${images}`;
  } else if (!line.text.trim()) {
    from = line.from;
    to = line.to;
    text = images;
  } else {
    from = to = line.to;
    text = `\n${images}`;
  }
  const hasNext = to < doc.length;
  if (!hasNext) text += "\n";
  const cursor = from + text.length + (hasNext ? 1 : 0);
  return { changes: { from, to, insert: text }, cursor };
}

/**
 * 붙여넣기: 클립보드에 파일이 있고 글자가 없거나 글자가 그 파일들의 이름뿐이면(Finder에서 복사한 그림 파일) 그림으로 넣는다.
 * 글자가 함께 있으면(표 계산 앱·웹 페이지) 지금처럼 글자만 붙는다. 파일을 얻지 못하면 글자만 붙는다.
 */
function pastedFiles(data: DataTransfer): File[] {
  const files = [...data.files];
  if (!files.length) return [];
  const text = data.getData("text/plain").trim();
  if (!text) return files;
  const names = new Set(files.map((f) => f.name.normalize("NFC")));
  const lines = text.split(/[\r\n]+/).map((l) => l.trim().normalize("NFC")).filter(Boolean);
  return lines.every((l) => names.has(l)) ? files : [];
}

/** 놓일 자리 표시: 줄 사이의 높이 0인 블록(그 안의 2px 선은 CSS가 그린다). 글을 밀지 않는다. */
class DropMarkWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const mark = document.createElement("div");
    mark.className = "cm-drop-mark";
    mark.setAttribute("aria-hidden", "true");
    return mark;
  }
  get estimatedHeight() {
    return 0;
  }
}

/** 놓일 자리: 그 자리(`pos`)의 위(`side` < 0)나 아래(`side` > 0). */
type DropMark = { pos: number; side: number };
const setDropMark = StateEffect.define<DropMark | null>();

const dropMarkField = StateField.define<DropMark | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setDropMark)) return e.value;
    return value && tr.docChanged ? { ...value, pos: tr.changes.mapPos(value.pos) } : value;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (mark) =>
      mark ? Decoration.set(Decoration.widget({ widget: new DropMarkWidget(), block: true, side: mark.side }).range(mark.pos)) : Decoration.none,
    ),
});

/**
 * 그 줄에 놓으면 그림의 윗변이 올 자리(design.md 화면 5): 덩어리면 그 아래 끝(간격 위젯·그림 블록보다 뒤), 빈 줄이면 그 줄의 위 끝,
 * 글자가 있는 줄(그림 줄 포함)이면 그 줄의 아래 끝. `imageInsert`와 같은 판단이다.
 */
function dropMarkAt(state: EditorState, pos: number): DropMark {
  const line = state.doc.lineAt(pos);
  const block = targetBlock(state, line);
  if (block) return { pos: state.doc.lineAt(block.to).to, side: 2 };
  return line.text.trim() ? { pos: line.to, side: 2 } : { pos: line.from, side: -1 };
}

const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");

/**
 * 파일 끌어다 놓기. 그림·표 위젯 위의 사건은 편집기의 사건 처리가 받지 않으므로(위젯이 사건을 무시한다) 편집기 바깥 틀에서 먼저(capture) 받는다.
 * 파일이 든 끌기만 받아 막으면 편집기의 기본 놓기(파일 내용을 글자로 넣기)는 돌지 않는다. 파일이 없는 끌기(본문의 글자, 다른 앱의 글자,
 * 목록의 노트)는 지금처럼 둔다.
 */
const dropImages = ViewPlugin.fromClass(
  class {
    constructor(readonly view: EditorView) {
      for (const type of ["dragenter", "dragover"] as const) view.dom.addEventListener(type, this.over, true);
      view.dom.addEventListener("dragleave", this.leave, true);
      view.dom.addEventListener("drop", this.drop, true);
    }
    /** 끄는 동안 놓일 자리를 보인다. 커서와 글은 움직이지 않는다. */
    over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = "copy";
      const mark = dropMarkAt(this.view.state, this.view.posAtCoords({ x: e.clientX, y: e.clientY }, false));
      const now = this.view.state.field(dropMarkField);
      if (now?.pos !== mark.pos || now.side !== mark.side) this.view.dispatch({ effects: setDropMark.of(mark) });
    };
    /** 편집기 안의 다른 요소로 옮겨 간 것은 떠난 것이 아니다. 밖으로 나가거나 Esc로 그만두면 지운다. */
    leave = (e: DragEvent) => {
      if (!(e.relatedTarget instanceof Node && this.view.dom.contains(e.relatedTarget))) this.clear();
    };
    /** 그림으로 넣는다(그림이 아닌 것은 알림만). 여러 개는 놓은 순서대로이고, 기준은 커서가 아니라 놓은 자리의 줄이다. */
    drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      this.clear();
      const files = [...(e.dataTransfer?.files ?? [])];
      if (!files.length) return;
      const pos = this.view.posAtCoords({ x: e.clientX, y: e.clientY }, false);
      void placeImages(this.view, pos, files.map((f) => saveFile(this.view, f)));
    };
    clear() {
      if (this.view.state.field(dropMarkField)) this.view.dispatch({ effects: setDropMark.of(null) });
    }
    destroy() {
      for (const type of ["dragenter", "dragover"] as const) this.view.dom.removeEventListener(type, this.over, true);
      this.view.dom.removeEventListener("dragleave", this.leave, true);
      this.view.dom.removeEventListener("drop", this.drop, true);
    }
  },
);

const pasteImages = EditorView.domEventHandlers({
  paste(e, view) {
    const files = e.clipboardData ? pastedFiles(e.clipboardData) : [];
    if (!files.length) return false;
    e.preventDefault();
    const text = e.clipboardData!.getData("text/plain");
    void placeImages(view, view.state.selection.main.head, files.map((f) => saveFile(view, f)), text);
    return true;
  },
});

export const imageInserting = [pendingField, dropMarkField, dropImages, pasteImages];
