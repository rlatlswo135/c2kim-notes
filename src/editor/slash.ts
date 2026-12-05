import { syntaxTree } from "@codemirror/language";
import { isolateHistory } from "@codemirror/commands";
import { Prec, StateEffect, StateField, type EditorState, type Transaction } from "@codemirror/state";
import { EditorView, keymap, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import type { BlockIconName } from "../components/blockIcons";

/*
 * 슬래시 메뉴(S009): 띄어쓰기 말고는 아무 글자도 없는 줄에서 `/`를 치면 뜬다. 상태(열림·`/` 자리·친 글자·골라진 차례)는 여기 상태 필드에 두고,
 * 메뉴의 모습은 components/SlashMenu.tsx가 이 상태로 그린다. 포커스는 늘 편집기에 있다.
 */

export interface SlashItem {
  group: "넣기" | "글 모양";
  icon: BlockIconName;
  label: string;
  /** 오른쪽의 원문 힌트. 오늘 날짜는 메뉴가 뜰 때의 날짜다. */
  hint: string | (() => string);
  /** 걸러 칠 때 이름 말고도 걸리는 말(소문자). */
  keys: string[];
  /** 들어가는 원문과, 넣은 뒤의 선택(원문 안의 거리). 여러 줄 블록이면 위아래 문단과 빈 줄로 띄운다. */
  insert: () => { text: string; anchor: number; head?: number; block?: boolean };
}

/** 이 기기의 시간대로 본 오늘 날짜 `2026-12-05`(UTC로 바꾸지 않는다: 오전 9시 전에 하루 전 날짜가 되면 안 된다). */
export function today(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

const prefix = (text: string) => () => ({ text, anchor: text.length });
const callout = (kind: string, label: string, icon: BlockIconName): SlashItem => ({
  group: "넣기",
  icon,
  label,
  hint: `[!${kind}]`,
  keys: ["콜아웃", "callout", kind.toLowerCase()],
  insert: () => {
    const text = `> [!${kind}]\n> `;
    return { text, anchor: text.length, block: true };
  },
});

/** story.md 범위 2의 순서, 범위 3의 검색어, 범위 4의 원문. */
export const SLASH_ITEMS: SlashItem[] = [
  {
    group: "넣기",
    icon: "table",
    label: "표",
    hint: "| |",
    keys: ["table"],
    // `제목 1`이 선택된 채로 들어가 바로 덮어쓴다.
    insert: () => ({ text: "| 제목 1 | 제목 2 | 제목 3 |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |", anchor: 2, head: 6, block: true }),
  },
  { group: "넣기", icon: "code", label: "코드 블록", hint: "```", keys: ["code"], insert: () => ({ text: "```\n\n```", anchor: 4, block: true }) },
  callout("NOTE", "참고", "note"),
  callout("TIP", "팁", "tip"),
  callout("IMPORTANT", "중요", "important"),
  callout("WARNING", "주의", "warning"),
  callout("CAUTION", "경고", "caution"),
  { group: "넣기", icon: "date", label: "오늘 날짜", hint: () => today(), keys: ["date", "today"], insert: () => prefix(today())() },
  { group: "글 모양", icon: "h1", label: "제목 1", hint: "#", keys: ["heading", "h1"], insert: prefix("# ") },
  { group: "글 모양", icon: "h2", label: "제목 2", hint: "##", keys: ["heading", "h2"], insert: prefix("## ") },
  { group: "글 모양", icon: "h3", label: "제목 3", hint: "###", keys: ["heading", "h3"], insert: prefix("### ") },
  { group: "글 모양", icon: "bullet", label: "글머리 목록", hint: "-", keys: ["list", "bullet"], insert: prefix("- ") },
  { group: "글 모양", icon: "number", label: "번호 목록", hint: "1.", keys: ["list", "number"], insert: prefix("1. ") },
  { group: "글 모양", icon: "todo", label: "할 일", hint: "- [ ]", keys: ["todo", "task"], insert: prefix("- [ ] ") },
  { group: "글 모양", icon: "quote", label: "인용", hint: ">", keys: ["quote"], insert: prefix("> ") },
  // 구분선 아래의 빈 줄이 아래 문단과 띄우는 빈 줄을 겸한다(커서가 그 줄에 있다).
  { group: "글 모양", icon: "divider", label: "구분선", hint: "---", keys: ["divider", "hr"], insert: () => ({ text: "---\n", anchor: 4 }) },
];

/** `/` 뒤에 친 글자가 이름이나 검색어에 든 항목(영문 대소문자를 가리지 않는다). 순서는 그대로다. */
export function slashItems(query: string): SlashItem[] {
  const q = query.toLowerCase();
  return SLASH_ITEMS.filter((item) => item.label.toLowerCase().includes(q) || item.keys.some((k) => k.includes(q)));
}

export interface SlashState {
  /** `/` 글자의 자리. */
  from: number;
  query: string;
  items: SlashItem[];
  /** 골라진 항목의 차례(`items` 안). 걸린 항목이 없으면 의미가 없다. */
  active: number;
}

export const closeSlash = StateEffect.define<null>();
export const setSlashActive = StateEffect.define<number>();

/** 코드블록 안인지(그 안에서는 `/`가 그냥 글자다). */
function inCode(state: EditorState, pos: number): boolean {
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent) {
    if (node.name === "FencedCode" || node.name === "CodeBlock") return true;
  }
  return false;
}

/** 이 입력이 메뉴를 여는가: 사용자가 `/` 하나를 쳤고, 그 줄에 띄어쓰기 말고 다른 글자가 없고, 코드블록 안이 아니다. */
function opened(tr: Transaction): number | null {
  if (!tr.isUserEvent("input.type") || tr.state.selection.ranges.length > 1) return null;
  let at = -1;
  let count = 0;
  tr.changes.iterChanges((fromA, _toA, fromB, _toB, inserted) => {
    count++;
    if (inserted.toString() === "/" && !inCode(tr.startState, fromA)) at = fromB;
  });
  if (count !== 1 || at < 0) return null;
  const line = tr.state.doc.lineAt(at);
  if (line.text.trim() !== "/" || tr.state.selection.main.head !== at + 1) return null;
  return at;
}

export const slashField = StateField.define<SlashState | null>({
  create: () => null,
  update(slash, tr) {
    for (const e of tr.effects) {
      if (e.is(closeSlash)) return null;
      if (e.is(setSlashActive) && slash) slash = { ...slash, active: e.value };
    }
    if (!slash) {
      // 메뉴는 `/`를 새로 쳤을 때만 뜬다(되돌리기로 돌아온 `/`나 닫힌 뒤 이어 친 글자로는 뜨지 않는다).
      const at = opened(tr);
      return at === null ? null : { from: at, query: "", items: SLASH_ITEMS, active: 0 };
    }
    if (!tr.docChanged && !tr.selection) return slash;
    const { doc, selection } = tr.state;
    const from = tr.changes.mapPos(slash.from, 1);
    // `/`를 지웠으면 닫는다.
    if (doc.sliceString(from, from + 1) !== "/" || tr.changes.mapPos(slash.from + 1, -1) !== from + 1) return null;
    // 커서가 `/` 앞이나 다른 줄로 가면 닫는다.
    const head = selection.main.head;
    if (selection.ranges.length > 1 || !selection.main.empty || head <= from || doc.lineAt(head).number !== doc.lineAt(from).number) return null;
    const query = doc.sliceString(from + 1, head);
    if (query === slash.query) return from === slash.from ? slash : { ...slash, from };
    const items = slashItems(query);
    // 걸리는 항목이 없는 채 띄어쓰기를 치면 닫는다.
    if (items.length === 0 && query.endsWith(" ")) return null;
    return { from, query, items, active: 0 };
  },
});

/** 골라진 항목을 넣는다: 친 `/…`와 줄 앞의 띄어쓰기를 지우고 그 자리에 원문을 넣는다. 한 번의 되돌리기로 `/…`가 있던 상태로 돌아간다. */
export function pickSlash(view: EditorView, index?: number): boolean {
  const slash = view.state.field(slashField, false);
  const item = slash?.items[index ?? slash.active];
  if (!slash || !item) return false;
  const { doc } = view.state;
  const line = doc.lineAt(slash.from);
  const { text, anchor, head, block } = item.insert();
  // 여러 줄 블록은 위·아래 줄이 비어 있지 않으면 빈 줄로 띄운다(앞 문단에 붙거나 아래 문단이 블록에 붙지 않게).
  const before = block && line.number > 1 && doc.line(line.number - 1).text.trim() ? "\n" : "";
  const after = block && line.number < doc.lines && doc.line(line.number + 1).text.trim() ? "\n" : "";
  const at = line.from + before.length;
  view.dispatch({
    changes: { from: line.from, to: line.to, insert: before + text + after },
    selection: { anchor: at + anchor, head: at + (head ?? anchor) },
    effects: closeSlash.of(null),
    annotations: isolateHistory.of("full"),
    userEvent: "input.complete",
    scrollIntoView: true,
  });
  return true;
}

const whenOpen = (run: (view: EditorView, slash: SlashState) => boolean) => (view: EditorView) => {
  const slash = view.state.field(slashField, false);
  return slash ? run(view, slash) : false;
};
const move = (dir: 1 | -1) =>
  whenOpen((view, slash) => {
    const n = slash.items.length;
    if (n) view.dispatch({ effects: setSlashActive.of((slash.active + dir + n) % n) });
    return true;
  });

/** 메뉴가 떠 있는 동안 ↑↓·Enter·Tab·Esc는 메뉴가 먼저 받는다(목록의 Enter 잇기, 커서 이동보다 앞). */
const slashKeys = Prec.highest(
  keymap.of([
    { key: "ArrowDown", run: move(1) },
    { key: "ArrowUp", run: move(-1) },
    {
      key: "Enter",
      run: whenOpen((view, slash) => {
        if (slash.items.length) return pickSlash(view);
        // 걸린 항목이 없으면 메뉴만 닫고 보통의 Enter로 간다.
        view.dispatch({ effects: closeSlash.of(null) });
        return false;
      }),
    },
    { key: "Tab", run: whenOpen((view, slash) => (slash.items.length ? pickSlash(view) : true)) },
    {
      key: "Escape",
      run: whenOpen((view) => {
        view.dispatch({ effects: closeSlash.of(null) });
        return true;
      }),
    },
  ]),
);

/** 한글처럼 조합 중인 글자가 있을 때의 Enter를 조합이 끝난 뒤 고르는 것으로 바꾼 뒤, 같은 Enter가 한 번 더 오면 삼키는 시간. */
const COMPOSE_ENTER_MS = 100;

/**
 * 조합 중의 Enter: 편집기는 조합을 마치는 Enter를 키 묶음에 보내지 않는다(Safari는 조합이 끝난 직후의 Enter도).
 * 그래서 메뉴가 떠 있는데 Enter를 아무도 받지 않았으면 조합이 끝난 뒤 골라진 항목을 넣는다(완료 조건 13: `/표` 조합 중 Enter).
 * 메뉴 밖을 누르거나 편집기가 포커스를 잃으면 메뉴를 닫는다(누른 클릭은 평소대로 커서를 옮긴다).
 */
const slashInput = ViewPlugin.fromClass(
  class {
    pending = false;
    pickedAt = 0;
    constructor(readonly view: EditorView) {
      view.dom.addEventListener("keydown", this.swallow, true);
      view.contentDOM.addEventListener("keydown", this.onKeyDown);
    }
    /** 조합을 마친 뒤 넣었는데 같은 Enter가 키로 한 번 더 오면 줄이 바뀌지 않게 삼킨다. */
    swallow = (e: KeyboardEvent) => {
      if (e.key === "Enter" && !e.isComposing && Date.now() - this.pickedAt < COMPOSE_ENTER_MS) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Enter") return;
      // 편집기의 키 처리가 끝난 뒤에 본다: 메뉴의 Enter가 받았으면 메뉴는 이미 닫혀 있다.
      setTimeout(() => {
        if (e.defaultPrevented || !this.view.state.field(slashField, false)?.items.length) return;
        this.pending = true;
        this.flush();
      });
    };
    flush() {
      if (!this.pending || this.view.composing) return;
      this.pending = false;
      if (pickSlash(this.view)) this.pickedAt = Date.now();
    }
    update(update: ViewUpdate) {
      if (this.pending && !update.view.composing) setTimeout(() => this.flush());
    }
    destroy() {
      this.view.dom.removeEventListener("keydown", this.swallow, true);
      this.view.contentDOM.removeEventListener("keydown", this.onKeyDown);
    }
  },
  {
    eventHandlers: {
      mousedown(_e, view) {
        if (view.state.field(slashField, false)) view.dispatch({ effects: closeSlash.of(null) });
        return false;
      },
      blur(_e, view) {
        if (view.state.field(slashField, false)) view.dispatch({ effects: closeSlash.of(null) });
        return false;
      },
    },
  },
);

/** 골라진 항목의 id(메뉴의 `role="option"`). 편집기의 `aria-activedescendant`가 가리킨다. */
export const slashOptionId = (index: number) => `slash-option-${index}`;

const slashAria = EditorView.contentAttributes.compute([slashField], (state): Record<string, string> => {
  const slash = state.field(slashField);
  return slash?.items.length ? { "aria-activedescendant": slashOptionId(slash.active) } : {};
});

export const slashMenu = [slashField, slashKeys, slashInput, slashAria];
