import { syntaxTree } from "@codemirror/language";
import type { EditorState, Range, Text } from "@codemirror/state";
import { Decoration, EditorView, keymap, WidgetType } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { hasModKey } from "../platform";
import { footnoteJump } from "./footnote";

/*
 * 표(S009): 커서가 표 밖이면 표의 원문 줄 전체를 블록 위젯 하나(`table.cm-table`)로 바꾸고, 안이면 원문을 보인다.
 * 칸은 구문 트리에서 읽는다. 위젯 안을 누르면 편집기가 누른 칸의 원문 자리를 알려 주지 않으므로(위젯의 앞뒤 경계만 준다)
 * 칸마다 원문 자리를 적어 두고 위젯이 직접 커서를 놓는다. 클래스 이름은 styles/editor.css와 맞춘다.
 */

/** 칸 안의 글: 글자이거나, 꾸밈 클래스(`cm-strong` 등)를 입힌 묶음. 각주 번호는 그 참조의 원문 자리(`ref`, 문서 기준)를 든다. */
type Inline = string | { cls: string; children: Inline[]; ref?: number };

interface Cell {
  content: Inline[];
  /** 이 칸을 누르면 커서가 갈 자리(표의 시작에서 센 거리). */
  offset: number;
  /** 꾸밈 기호를 뺀 글자가 16자를 넘으면 줄을 바꾸는 칸이다(design.md). */
  long: boolean;
}

type Align = "" | "c" | "r";

interface TableData {
  align: Align[];
  head: Cell[];
  rows: Cell[][];
}

const LONG_CELL = 16;
const STYLE: Record<string, string> = {
  StrongEmphasis: "cm-strong",
  Emphasis: "cm-em",
  Strikethrough: "cm-strike",
  InlineCode: "cm-inline-code",
};
/** 칸 안에서 보이지 않는 기호. */
const MARKS = new Set(["EmphasisMark", "StrikethroughMark", "CodeMark", "LinkMark", "URL", "LinkTitle", "LinkLabel"]);

/** 각주 참조(S011)의 시작 자리 → 보이는 번호. 번호가 없는(설명 줄이 없는) 참조는 들어 있지 않다. */
export type FootnoteNumbers = ReadonlyMap<number, number>;

/**
 * `from`~`to` 안의 글을 꾸밈 묶음으로 읽는다. 모르는 구문(이미지 등)은 원문 그대로다. 각주 참조는 본문과 같은 위첨자 번호다.
 * 인라인 코드 안에는 이스케이프가 없지만 표의 `\|`는 거기서도 세로선 글자다(GitHub와 같다).
 */
function inline(doc: Text, parent: SyntaxNode, from: number, to: number, notes: FootnoteNumbers, code = false): Inline[] {
  const out: Inline[] = [];
  let pos = from;
  const text = (end: number) => {
    if (pos < end) out.push(code ? doc.sliceString(pos, end).replace(/\\\|/g, "|") : doc.sliceString(pos, end));
  };
  for (let child = parent.firstChild; child; child = child.nextSibling) {
    if (child.to <= from || child.from >= to) continue;
    text(child.from);
    pos = child.to;
    if (MARKS.has(child.name)) continue;
    if (child.name === "Escape") out.push(doc.sliceString(child.from + 1, child.to));
    else if (STYLE[child.name]) out.push({ cls: STYLE[child.name], children: inline(doc, child, child.from, child.to, notes, code || child.name === "InlineCode") });
    else if (child.name === "Link" && child.getChild("URL")) {
      const marks = child.getChildren("LinkMark");
      out.push({ cls: "cm-link", children: inline(doc, child, marks[0].to, marks[1]?.from ?? child.to, notes) });
    } else if (child.name === "Link" && notes.has(child.from)) out.push({ cls: "cm-fn-ref", children: [String(notes.get(child.from))], ref: child.from });
    else out.push(doc.sliceString(child.from, child.to));
  }
  text(to);
  return out;
}

const plainLength = (content: Inline[]): number =>
  content.reduce((n, part) => n + (typeof part === "string" ? part.length : plainLength(part.children)), 0);

/** 머리 줄·본문 줄 하나의 칸들. 세로선 사이마다 칸 하나이고, 맨 앞·맨 뒤의 세로선 바깥은 글이 있을 때만 칸이다. */
function readRow(doc: Text, row: SyntaxNode, base: number, notes: FootnoteNumbers): Cell[] {
  const pipes = row.getChildren("TableDelimiter");
  const bounds = [row.from, ...pipes.flatMap((p) => [p.from, p.to]), row.to];
  const cells: Cell[] = [];
  for (let i = 0; i < bounds.length; i += 2) {
    const [from, to] = [bounds[i], bounds[i + 1]];
    const edge = i === 0 || i === bounds.length - 2;
    if (edge && !doc.sliceString(from, to).trim()) continue;
    const node = row.getChildren("TableCell").find((c) => c.from >= from && c.to <= to);
    const content = node ? inline(doc, node, node.from, node.to, notes) : [];
    // 빈 칸은 세로선 뒤 한 칸 띄운 자리.
    const at = node ? node.from : Math.min(from + 1, to);
    cells.push({ content, offset: at - base, long: plainLength(content) > LONG_CELL });
  }
  return cells;
}

/** 구분 줄(`| :--- | :---: | ---: |`)의 정렬. 표시가 없으면 왼쪽. */
function readAlign(line: string): Align[] {
  const parts = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|");
  return parts.map((p) => {
    const t = p.trim();
    if (t.endsWith(":")) return t.startsWith(":") ? "c" : "r";
    return "";
  });
}

function readTable(doc: Text, table: SyntaxNode, base: number, notes: FootnoteNumbers): TableData {
  const header = table.getChild("TableHeader");
  const head = header ? readRow(doc, header, base, notes) : [];
  // 표 바로 아래의 TableDelimiter가 구분 줄이다(칸 사이의 세로선은 각 줄 안에 있다).
  const delim = table.getChild("TableDelimiter");
  const align = delim ? readAlign(doc.sliceString(delim.from, delim.to)) : [];
  const rowEnd = (row: SyntaxNode) => row.to - base;
  const rows = table.getChildren("TableRow").map((row) => {
    const cells = readRow(doc, row, base, notes).slice(0, head.length);
    // 머리 줄보다 칸이 모자라면 빈 칸을 채운다(누르면 그 줄의 끝).
    while (cells.length < head.length) cells.push({ content: [], offset: rowEnd(row), long: false });
    return cells;
  });
  return { align, head, rows };
}

function renderInline(parent: HTMLElement, content: Inline[], base: number) {
  for (const part of content) {
    if (typeof part === "string") parent.append(part);
    else {
      const span = document.createElement("span");
      span.className = part.cls;
      if (part.ref !== undefined) span.dataset.ref = String(part.ref - base);
      renderInline(span, part.children, base);
      parent.append(span);
    }
  }
}

/** 표의 원문 줄 전체를 대신하는 블록 위젯. 위아래 8px 간격은 위젯의 안쪽 여백이다(줄의 margin을 쓰지 않는다). */
class TableWidget extends WidgetType {
  constructor(
    readonly source: string,
    /** 원문 표의 시작 자리(읽은 때의 것). 칸 안 각주 번호의 원문 자리를 표 시작에서 센 거리로 적는 기준이다. */
    readonly base: number,
    readonly table: TableData,
    /** 펴진 접는 글의 내용 안이다(세로선이 이어지게 `cm-fold-body`를 붙인다). */
    readonly body: boolean,
    /** 표 안 각주의 (표 시작에서 센 자리:번호)들. 원문이 같아도 번호가 바뀌면(앞쪽에 각주를 넣거나 설명 줄을 바꾸면) 다시 그린다. */
    readonly notes: string,
  ) {
    super();
  }
  eq(other: TableWidget) {
    return other.source === this.source && other.body === this.body && other.notes === this.notes;
  }
  toDOM(view: EditorView) {
    const block = document.createElement("div");
    block.className = this.body ? "cm-table-block cm-fold-body" : "cm-table-block";
    const scroll = document.createElement("div");
    scroll.className = "cm-table-scroll";
    const el = document.createElement("table");
    el.className = "cm-table";
    const addRow = (parent: HTMLElement, cells: Cell[], tag: "th" | "td") => {
      const tr = document.createElement("tr");
      cells.forEach((cell, i) => {
        const td = document.createElement(tag);
        const cls = [this.table.align[i], cell.long ? "is-long" : ""].filter(Boolean).join(" ");
        if (cls) td.className = cls;
        td.dataset.offset = String(cell.offset);
        renderInline(td, cell.content, this.base);
        tr.append(td);
      });
      parent.append(tr);
    };
    const thead = document.createElement("thead");
    addRow(thead, this.table.head, "th");
    const tbody = document.createElement("tbody");
    for (const row of this.table.rows) addRow(tbody, row, "td");
    el.append(thead, tbody);
    scroll.append(el);
    block.append(scroll);
    // 누르면 원문으로 바뀌고 커서는 누른 칸의 원문에 간다. 칸 밖(위아래 간격)이면 가까운 끝. 링크도 열지 않는다(⌘+클릭 포함).
    // 각주 번호의 ⌘+클릭만은 본문의 번호처럼 설명 줄로 간다(S011).
    block.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const start = view.posAtDOM(block);
      const ref = hasModKey(e) && e.target instanceof Element ? e.target.closest<HTMLElement>("[data-ref]") : null;
      const jump = ref ? footnoteJump(view.state, start + Number(ref.dataset.ref)) : null;
      if (jump !== null) {
        view.dispatch({ selection: { anchor: jump }, scrollIntoView: true });
        view.focus();
        return;
      }
      const cell = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-offset]") : null;
      let pos: number;
      if (cell) pos = start + Number(cell.dataset.offset);
      else {
        const rect = block.getBoundingClientRect();
        pos = e.clientY > rect.top + rect.height / 2 ? start + this.source.length : start;
      }
      view.dispatch({ selection: { anchor: Math.min(pos, view.state.doc.length) } });
      view.focus();
    });
    return block;
  }
  get estimatedHeight() {
    return (this.table.rows.length + 1) * 42 + 16;
  }
  ignoreEvent() {
    return true;
  }
}

/** 표의 첫 줄 맨 앞부터 끝 줄 끝까지(구문 트리의 표는 줄 앞 들여쓰기를 뺀다). */
export function tableLines(doc: Text, table: SyntaxNode): { from: number; to: number } {
  return { from: doc.lineAt(table.from).from, to: doc.lineAt(table.to).to };
}

/** 커서가 표 밖일 때: 원문 줄 전체를 표 위젯으로 바꾸는 꾸밈. `body`는 펴진 접는 글의 내용 안인지다. */
export function tableWidget(doc: Text, table: SyntaxNode, body: boolean, notes: FootnoteNumbers): Range<Decoration> {
  const { from, to } = tableLines(doc, table);
  const inTable = [...notes].filter(([at]) => at >= from && at <= to).map(([at, n]) => `${at - from}:${n}`);
  const widget = new TableWidget(doc.sliceString(from, to), from, readTable(doc, table, from, notes), body, inTable.join(","));
  return Decoration.replace({ widget, block: true }).range(from, to);
}

const rawMark = Decoration.mark({ class: "cm-md-mark" });
const rawHead = Decoration.line({ class: "cm-table-raw-head" });

/** 커서가 표 안일 때: 모든 줄의 세로선과 구분 줄을 원문 기호 색으로, 머리 줄의 글자는 굵게. 칸 안의 꾸밈은 지금 규칙 그대로다. */
export function rawTable(doc: Text, table: SyntaxNode): Range<Decoration>[] {
  const deco: Range<Decoration>[] = [];
  const header = table.getChild("TableHeader");
  if (header) deco.push(rawHead.range(doc.lineAt(header.from).from));
  const cursor = table.cursor();
  while (cursor.next() && cursor.from < table.to) {
    if (cursor.name === "TableDelimiter" && cursor.from < cursor.to) deco.push(rawMark.range(cursor.from, cursor.to));
  }
  return deco;
}

/** 그 줄이 든 표(문서 바로 아래의 것)의 줄 범위. 없으면 null. */
function tableAtLine(state: EditorState, n: number): { from: number; to: number } | null {
  const line = state.doc.line(n);
  let found: { from: number; to: number } | null = null;
  syntaxTree(state).iterate({
    from: line.from,
    to: line.to,
    enter(node) {
      if (found) return false;
      if (node.name === "Table" && node.node.parent?.name === "Document") found = tableLines(state.doc, node.node);
      return node.name === "Document";
    },
  });
  return found;
}

/**
 * ↑·↓로 위아래 줄에서 표에 들어오기: 표 위젯 앞뒤에서 편집기의 위아래 이동은 어느 줄에 놓일지 정해져 있지 않다.
 * 바로 위(↑)·아래(↓) 줄이 표이고 기본 이동이 지금 줄을 벗어나면, 아래에서 올라올 때는 표의 마지막 줄, 위에서 내려올 때는 첫 줄에
 * 같은 칸 위치(줄이 짧으면 끝)로 커서를 놓는다. 긴 줄이 여러 줄로 넘어간 안에서의 이동은 그대로 둔다.
 */
function enterTable(forward: boolean) {
  return (view: EditorView) => {
    const { state } = view;
    const sel = state.selection;
    if (sel.ranges.length > 1 || !sel.main.empty) return false;
    const line = state.doc.lineAt(sel.main.head);
    const next = forward ? line.number + 1 : line.number - 1;
    if (next < 1 || next > state.doc.lines) return false;
    const table = tableAtLine(state, next);
    if (!table || (line.from >= table.from && line.to <= table.to)) return false;
    if (state.doc.lineAt(view.moveVertically(sel.main, forward).head).number === line.number) return false;
    const target = state.doc.lineAt(forward ? table.from : table.to);
    const pos = target.from + Math.min(sel.main.head - line.from, target.length);
    view.dispatch({ selection: { anchor: pos }, scrollIntoView: true, userEvent: "select" });
    return true;
  };
}

export const tableKeys = keymap.of([
  { key: "ArrowUp", run: enterTable(false) },
  { key: "ArrowDown", run: enterTable(true) },
]);
