import { syntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState, MapMode, StateEffect, StateField, type SelectionRange, type Transaction, type TransactionSpec } from "@codemirror/state";
import { keymap, type EditorView } from "@codemirror/view";
import { currentMatch, setFind, stepFind } from "./find";

/*
 * 접는 글(S011): 줄의 맨 앞의 `<details>`(`<details open>`)부터 같은 깊이의 줄 맨 앞 `</details>`까지다. 안에 또 접는 글이 있으면 짝을 세고,
 * 바깥 것만 접는 글로 본다. 코드 블록 안의 줄은 세지 않는다. 구문 트리의 HTML 덩어리는 빈 줄에서 끊겨 여는 줄과 닫는 줄의 짝을 알 수 없어
 * 줄의 모양으로 알아본다. 여닫은 상태는 보기 상태라 문서를 바꾸지 않고(저장·되돌리기 밖) 이 상태 필드에만 둔다.
 */

export interface Fold {
  /** 여는 줄(`<details>`)의 맨 앞. */
  from: number;
  /** 여는 줄의 `<details>`(`<details open>`) 바로 뒤. 제목이 없을 때 제목을 누르면 커서가 가는 자리다. */
  openTagEnd: number;
  /** 제목 줄(`<summary>`가 있는 줄, 없으면 여는 줄)의 맨 앞과 끝. */
  headFrom: number;
  headTo: number;
  /** 닫는 줄의 맨 앞과 끝. */
  closeFrom: number;
  closeTo: number;
  /** `<summary>` 안의 원문 자리. `<summary>`가 없으면 null. */
  summary: { from: number; to: number } | null;
  /** 보이는 제목: `<summary>` 안의 글자에서 태그를 뗀 것. 없거나 비어 있으면 "". */
  title: string;
  /** 원문이 `<details open>`인지(처음 상태). */
  initial: boolean;
  open: boolean;
}

const OPEN_LINE = /^<details( open)?>/i;
const CLOSE_LINE = /^<\/details>/i;
const SUMMARY = /<summary>(.*?)<\/summary>/i;

/** 제목 줄과 닫는 줄 사이의 줄들(내용). 그런 줄이 없으면 null. */
export function foldBody(fold: Fold): { from: number; to: number } | null {
  return fold.closeFrom > fold.headTo + 1 ? { from: fold.headTo + 1, to: fold.closeFrom - 1 } : null;
}

/** 코드 블록(울타리·들여쓰기)의 줄 번호. */
function codeLines(state: EditorState): Set<number> {
  const lines = new Set<number>();
  const { doc } = state;
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name !== "FencedCode" && node.name !== "CodeBlock") return;
      const last = doc.lineAt(node.to).number;
      for (let n = doc.lineAt(node.from).number; n <= last; n++) lines.add(n);
      return false;
    },
  });
  return lines;
}

type Found = Omit<Fold, "open">;

function readFold(state: EditorState, openLine: number, closeLine: number): Found {
  const { doc } = state;
  const open = doc.line(openLine);
  const close = doc.line(closeLine);
  const openTagEnd = open.from + OPEN_LINE.exec(open.text)![0].length;
  // `<summary>`는 여는 줄 안(`<details><summary>…`)이나 바로 다음 줄에 있다.
  let head = open;
  let m = SUMMARY.exec(open.text.slice(openTagEnd - open.from));
  let at = openTagEnd;
  if (!m && openLine + 1 < closeLine) {
    const next = doc.line(openLine + 1);
    const lead = next.text.length - next.text.trimStart().length;
    const sm = next.text.trimStart().startsWith("<summary>") ? SUMMARY.exec(next.text.slice(lead)) : null;
    if (sm) {
      head = next;
      m = sm;
      at = next.from + lead;
    }
  }
  const summaryFrom = m ? at + m.index + "<summary>".length : -1;
  return {
    from: open.from,
    openTagEnd,
    headFrom: head.from,
    headTo: head.to,
    closeFrom: close.from,
    closeTo: close.to,
    summary: m ? { from: summaryFrom, to: summaryFrom + m[1].length } : null,
    title: m ? m[1].replace(/<[^>]*>/g, "").trim() : "",
    initial: !!OPEN_LINE.exec(open.text)![1],
  };
}

/** 문서의 접는 글(바깥 것만, 위에서부터). 닫히지 않은 여는 줄은 접는 글이 아니고, 그 아래부터 다시 센다. */
function scanFolds(state: EditorState): Found[] {
  const { doc } = state;
  const code = codeLines(state);
  const folds: Found[] = [];
  let start = 1;
  while (start <= doc.lines) {
    const stack: number[] = [];
    for (let n = start; n <= doc.lines; n++) {
      if (code.has(n)) continue;
      const text = doc.line(n).text;
      if (OPEN_LINE.test(text)) stack.push(n);
      else if (CLOSE_LINE.test(text) && stack.length) {
        const open = stack.pop()!;
        if (!stack.length) folds.push(readFold(state, open, n));
      }
    }
    if (!stack.length) break;
    start = stack[0] + 1;
  }
  return folds;
}

/** 선택의 움직이는 끝 가운데 `from`~`to`(끝 포함)에 든 것이 있는지. */
function headIn(state: EditorState, from: number, to: number): boolean {
  return state.selection.ranges.some((r) => r.head >= from && r.head <= to);
}

/**
 * 문서·구문 트리가 바뀐 뒤 접는 글을 다시 모은다. 여는 줄과 닫는 줄의 맨 앞을 변경에 따라 옮겨 둘 다 맞는 것은 같은 접는 글이라 상태를 잇는다.
 * 그 줄의 첫 글자가 지워졌으면 잇지 않는다(접는 글이 아니게 됐다가 다시 생긴 것은 새것이다).
 * 새것은 원문을 따르되, 커서(움직이는 끝)가 그 안(여는 줄~닫는 줄)에 있으면 펴진 채 시작한다(손으로 닫는 줄을 친 것, 메뉴로 넣은 것).
 */
function rescan(folds: readonly Fold[], tr: Transaction): Fold[] {
  const kept = new Map<string, boolean>();
  for (const f of folds) {
    const from = tr.changes.mapPos(f.from, 1, MapMode.TrackAfter);
    const close = tr.changes.mapPos(f.closeFrom, 1, MapMode.TrackAfter);
    if (from !== null && close !== null) kept.set(`${from}:${close}`, f.open);
  }
  return scanFolds(tr.state).map((f) => ({
    ...f,
    open: kept.get(`${f.from}:${f.closeFrom}`) ?? (f.initial || headIn(tr.state, f.from, f.closeTo)),
  }));
}

/**
 * 찾기의 지금 일치가 막 옮겨졌는지: 찾을 말을 바꾸거나 다음·이전으로 갔거나, 앞의 지금 것을 변경에 따라 옮긴 자리와 지금 것이 다르다.
 * 본문을 고치면 찾기 상태가 새로 만들어지므로 상태가 바뀐 것만으로는 가리지 않는다(지금 것이 그대로면 사용자가 접은 글을 다시 펴지 않는다).
 */
function matchMoved(tr: Transaction): { from: number } | null {
  const now = currentMatch(tr.state);
  if (!now) return null;
  const before = currentMatch(tr.startState);
  const stepped = tr.effects.some((e) => e.is(setFind) || e.is(stepFind));
  return stepped || !before || tr.changes.mapPos(before.from, 1) !== now.from ? now : null;
}

/** 커서(움직이는 끝)나, 막 옮겨진 찾기의 지금 일치가 접힌 내용 안이면 그 접는 글을 편다. */
function openReached(folds: Fold[], tr: Transaction): Fold[] {
  const match = matchMoved(tr);
  let changed = false;
  const next = folds.map((f) => {
    const body = foldBody(f);
    if (f.open || !body) return f;
    if (headIn(tr.state, body.from, body.to) || (match && match.from >= body.from && match.from <= body.to)) {
      changed = true;
      return { ...f, open: true };
    }
    return f;
  });
  return changed ? next : folds;
}

/** 제목 줄의 맨 앞(`headFrom`)으로 가리킨 접는 글을 접거나 편다. */
export const toggleFold = StateEffect.define<number>();

/**
 * 여닫기 단추: 커서는 그대로다. 다만 접을 때 선택의 어느 한 끝이라도 내용 안에 있으면 선택을 풀고 닫는 줄 다음 줄의 맨 앞
 * (다음 줄이 없으면 닫는 줄의 끝)에 커서 하나를 둔다(커서 때문에 곧바로 다시 펴지지 않게).
 */
export function toggleSpec(state: EditorState, headFrom: number): TransactionSpec | null {
  const fold = state.field(foldField).find((f) => f.headFrom === headFrom);
  if (!fold) return null;
  const effects = toggleFold.of(headFrom);
  const body = foldBody(fold);
  const inside = (pos: number) => !!body && pos >= body.from && pos <= body.to;
  if (!fold.open || !state.selection.ranges.some((r) => inside(r.anchor) || inside(r.head))) return { effects };
  const close = state.doc.lineAt(fold.closeFrom);
  const after = close.number < state.doc.lines ? close.to + 1 : close.to;
  return { effects, selection: { anchor: after } };
}

/**
 * 제목 글자를 눌렀을 때 커서가 갈 원문 자리: 원문의 제목 글자에서 누른 글자 자리(`offset`, 모르면 제목의 맨 앞).
 * 제목 안에 태그가 있어 보이는 글자와 원문이 다르면 제목의 맨 앞이다. 제목이 없거나 비어 있으면 여는 줄 `<details>`의 끝.
 */
export function titleCursor(state: EditorState, headFrom: number, offset: number | null): number {
  const fold = state.field(foldField).find((f) => f.headFrom === headFrom);
  if (!fold) return headFrom;
  if (!fold.title || !fold.summary) return fold.openTagEnd;
  const raw = state.sliceDoc(fold.summary.from, fold.summary.to);
  const lead = raw.length - raw.trimStart().length;
  const plain = raw.trim() === fold.title;
  return fold.summary.from + lead + (plain && offset !== null ? Math.min(offset, fold.title.length) : 0);
}

export const foldField = StateField.define<readonly Fold[]>({
  create: (state) => scanFolds(state).map((f) => ({ ...f, open: f.initial })),
  update(folds, tr) {
    let next = folds as Fold[];
    if (tr.docChanged || syntaxTree(tr.state) !== syntaxTree(tr.startState)) next = rescan(folds, tr);
    for (const e of tr.effects) {
      if (e.is(toggleFold)) next = next.map((f) => (f.headFrom === e.value ? { ...f, open: !f.open } : f));
    }
    return openReached(next, tr);
  },
});

/** 커서(선택이 걸친 줄 포함)가 여는 줄·제목 줄·닫는 줄 가운데 하나에 있어 그 줄들이 원문으로 보이는지. */
export function foldShown(state: EditorState, fold: Fold): boolean {
  const { doc } = state;
  const lines = [doc.lineAt(fold.from).number, doc.lineAt(fold.headFrom).number, doc.lineAt(fold.closeFrom).number];
  return state.selection.ranges.some((r) => {
    const first = doc.lineAt(r.from).number;
    const last = doc.lineAt(r.to).number;
    return lines.some((n) => n >= first && n <= last);
  });
}

/** 보이지 않는 줄들(접힌 내용, 원문이 드러나지 않은 닫는 줄). 여는 줄은 ↓·→로 들어가는 줄이라 넣지 않는다. */
function hiddenRange(state: EditorState, fold: Fold): { from: number; to: number } | null {
  const body = foldBody(fold);
  const shown = foldShown(state, fold);
  if (!fold.open && body) return { from: body.from, to: shown ? body.to : fold.closeTo };
  return shown ? null : { from: fold.closeFrom, to: fold.closeTo };
}

/**
 * 화살표로 움직인 커서·선택의 움직이는 끝이 보이지 않는 줄에 떨어지면 보이는 줄로 넘긴다(Shift로 늘리는 선택도 펴지 않고 통째로 지나간다).
 * 앞으로 가면 그 아래 줄, 뒤로 가면 그 위 줄이다. 줄 끝을 넘은 ←·→(한 글자만 움직임)는 그 줄의 맨 앞·끝, 위아래는 같은 칸(줄이 짧으면 끝)이다.
 * 아래에 줄이 없으면(문서 끝으로 가기) 그대로 둔다. 포인터·검색·되돌리기로 놓인 커서는 넘기지 않는다: 그때는 접는 글이 펴진다(`openReached`).
 */
const skipHidden = EditorState.transactionFilter.of((tr) => {
  if (tr.docChanged || !tr.selection || !tr.isUserEvent("select") || tr.isUserEvent("select.pointer")) return tr;
  const start = tr.startState;
  const hidden = start.field(foldField, false)?.flatMap((f) => hiddenRange(start, f) ?? []) ?? [];
  if (!hidden.length) return tr;
  const { doc } = start;
  const before = start.selection;
  let changed = false;
  const ranges = tr.selection.ranges.map((range, i): SelectionRange => {
    const old = before.ranges[Math.min(i, before.ranges.length - 1)].head;
    const area = hidden.find((h) => range.head >= h.from && range.head <= h.to);
    if (!area || range.head === old) return range;
    const forward = range.head > old;
    const edge = doc.lineAt(forward ? area.to : area.from).number + (forward ? 1 : -1);
    if (edge < 1 || edge > doc.lines) return range;
    const target = doc.line(edge);
    const oldLine = doc.lineAt(old);
    let head: number;
    if (Math.abs(range.head - old) === 1) head = forward ? target.from : target.to;
    else head = target.from + Math.min(old - oldLine.from, target.length);
    changed = true;
    return range.empty ? EditorSelection.cursor(head) : EditorSelection.range(range.anchor, head);
  });
  return changed ? [tr, { selection: EditorSelection.create(ranges, tr.selection.mainIndex), sequential: true }] : tr;
});

/**
 * 위 줄에서 ↓로 접는 글에 들어오기: 원문이 드러나지 않은 여는 줄(`<details>`)은 높이 0으로 가려져 편집기의 위아래 이동이 건너뛴다.
 * 바로 아래 줄이 그런 여는 줄이고 기본 이동이 그 줄에 닿지 않으면 그 줄에 커서를 놓는다(원문이 드러난다). 그림 줄의 `enterImage`와 같은 방식.
 */
function enterOpenLine(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection;
  if (sel.ranges.length > 1 || !sel.main.empty) return false;
  const line = state.doc.lineAt(sel.main.head);
  if (line.number >= state.doc.lines) return false;
  const next = state.doc.line(line.number + 1);
  const fold = state.field(foldField, false)?.find((f) => f.from === next.from && f.headFrom !== f.from);
  if (!fold || foldShown(state, fold)) return false;
  if (state.doc.lineAt(view.moveVertically(sel.main, true).head).number === next.number) return false;
  view.dispatch({ selection: { anchor: next.from + Math.min(sel.main.head - line.from, next.length) }, scrollIntoView: true, userEvent: "select" });
  return true;
}

/** 접는 글의 커서 이동: 보이지 않는 줄 건너뛰기와 ↓로 여는 줄에 들어오기. 표·그림의 ↑·↓ 키보다 먼저 둔다. */
export const foldKeys = [skipHidden, keymap.of([{ key: "ArrowDown", run: enterOpenLine }])];
