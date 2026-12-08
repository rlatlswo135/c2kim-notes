import { syntaxTree } from "@codemirror/language";
import { isolateHistory } from "@codemirror/commands";
import { Prec, StateEffect, StateField, type EditorState, type Transaction } from "@codemirror/state";
import { EditorView, keymap, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import type { BlockIconName } from "../components/blockIcons";
import { pickImage, placeImages } from "./imageInsert";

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
  /**
   * 들어가는 원문과, 넣은 뒤의 선택(원문 안의 거리). 여러 줄 블록은 위·아래 문단과 빈 줄로 띄운다(`gap`):
   * `around`는 위아래 모두, `above`는 위만(구분선은 원문 끝의 빈 줄이 아래를 띄운다).
   */
  insert: () => { text: string; anchor: number; head?: number; gap?: "around" | "above" };
  /** 넣은 뒤 이어서 할 일. `at`은 넣은 원문의 시작 자리다(`이미지`: 비운 그 줄에서 고르기 창을 연다). */
  then?: (view: EditorView, at: number) => void;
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
    return { text, anchor: text.length, gap: "around" };
  },
});

/** S009 story.md 범위 2의 순서, 범위 3의 검색어, 범위 4의 원문. `이미지`는 S010 범위 3, `접는 글`은 S011 범위 5, `수식`·`다이어그램`은 S012 범위 13. */
export const SLASH_ITEMS: SlashItem[] = [
  {
    group: "넣기",
    icon: "table",
    label: "표",
    hint: "| |",
    keys: ["table"],
    // `제목 1`이 선택된 채로 들어가 바로 덮어쓴다.
    insert: () => ({ text: "| 제목 1 | 제목 2 | 제목 3 |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |", anchor: 2, head: 6, gap: "around" }),
  },
  {
    group: "넣기",
    icon: "image",
    label: "이미지",
    hint: "![]()",
    keys: ["image", "img", "그림", "사진"],
    // 친 `/…`를 지우고 그 줄에서 고르기 창을 연다. 고른 그림은 저장이 끝난 뒤 그 줄에 들어간다(취소하면 아무것도 들어가지 않는다).
    insert: () => ({ text: "", anchor: 0 }),
    then: (view, at) => void placeImages(view, at, [pickImage(view)]),
  },
  { group: "넣기", icon: "code", label: "코드 블록", hint: "```", keys: ["code"], insert: () => ({ text: "```\n\n```", anchor: 4, gap: "around" }) },
  {
    group: "넣기",
    icon: "fold",
    label: "접는 글",
    hint: "<details>",
    keys: ["토글", "toggle", "접기", "fold", "details"],
    // `제목`이 선택된 채로 들어간다. 내용 위아래의 빈 줄은 GitHub가 내용을 마크다운으로 읽게 한다(내용은 가운데 빈 줄). 커서가 안에 있어 펴진 채 시작한다(fold.ts).
    insert: () => {
      const text = "<details>\n<summary>제목</summary>\n\n\n\n</details>";
      const anchor = text.indexOf("제목");
      return { text, anchor, head: anchor + 2, gap: "around" };
    },
  },
  // S012 범위 13. 수식은 커서가 가운데 빈 줄에 있다(커서가 놓인 빈 줄은 블록을 끊지 않는다).
  { group: "넣기", icon: "math", label: "수식", hint: "$$", keys: ["math", "latex", "tex", "katex", "수학"], insert: () => ({ text: "$$\n\n$$", anchor: 3, gap: "around" }) },
  {
    group: "넣기",
    icon: "diagram",
    label: "다이어그램",
    hint: "```mermaid",
    keys: ["diagram", "mermaid", "flowchart", "순서도", "도표"],
    // 그려지는 예시 두 줄이 들어가고(빈 다이어그램은 오류다) 커서는 셋째 줄의 끝: 넣자마자 원문 아래에 그림이 보인다.
    insert: () => {
      const text = "```mermaid\nflowchart LR\n  A[시작] --> B[끝]\n```";
      return { text, anchor: text.lastIndexOf("\n"), gap: "around" };
    },
  },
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
  // 위 문단에 붙으면 `---`가 그 문단을 제목으로 만든다. 아래는 원문 끝의 빈 줄(커서가 있는 줄)이 띄운다.
  { group: "글 모양", icon: "divider", label: "구분선", hint: "---", keys: ["divider", "hr"], insert: () => ({ text: "---\n", anchor: 4, gap: "above" }) },
];

/** `/` 뒤에 친 글자가 이름이나 검색어에 든 항목(영문 대소문자를 가리지 않는다). 순서는 그대로다. */
export function slashItems(query: string): SlashItem[] {
  const q = query.toLowerCase();
  return SLASH_ITEMS.filter((item) => item.label.toLowerCase().includes(q) || item.keys.some((k) => k.includes(q)));
}

export interface SlashState {
  /** 메뉴가 뜰 때마다 새 번호. 조합 중 Enter의 예약이 그 메뉴에만 걸리게 한다. */
  session: number;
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

/**
 * 이 입력이 메뉴를 여는가: 사용자가 `/` 하나를 쳤고, 치기 전에도 친 뒤에도 그 줄에 띄어쓰기 말고 다른 글자가 없고, 코드블록 안이 아니다.
 * 글자를 선택한 채 `/`를 쳐서 글이 `/`로 바뀐 것은 아니다(선택한 글을 블록으로 바꾸기는 하지 않는다).
 */
function opened(tr: Transaction): number | null {
  if (!tr.isUserEvent("input.type") || tr.state.selection.ranges.length > 1) return null;
  let at = -1;
  let count = 0;
  tr.changes.iterChanges((fromA, toA, fromB, _toB, inserted) => {
    count++;
    const before = tr.startState.doc.lineAt(fromA);
    if (inserted.toString() === "/" && toA <= before.to && !before.text.trim() && !inCode(tr.startState, fromA)) at = fromB;
  });
  if (count !== 1 || at < 0) return null;
  const line = tr.state.doc.lineAt(at);
  if (line.text.trim() !== "/" || tr.state.selection.main.head !== at + 1) return null;
  return at;
}

let sessions = 0;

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
      return at === null ? null : { session: ++sessions, from: at, query: "", items: SLASH_ITEMS, active: 0 };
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
    return { ...slash, from, query, items, active: 0 };
  },
});

/** 골라진 항목을 넣는다: 친 `/…`와 줄 앞의 띄어쓰기를 지우고 그 자리에 원문을 넣는다. 한 번의 되돌리기로 `/…`가 있던 상태로 돌아간다. */
export function pickSlash(view: EditorView, index?: number): boolean {
  const slash = view.state.field(slashField, false);
  const item = slash?.items[index ?? slash.active];
  if (!slash || !item) return false;
  const { doc } = view.state;
  const line = doc.lineAt(slash.from);
  const { text, anchor, head, gap } = item.insert();
  // 여러 줄 블록은 위·아래 줄이 비어 있지 않으면 빈 줄로 띄운다(앞 문단에 붙거나 아래 문단이 블록에 붙지 않게).
  const before = gap && line.number > 1 && doc.line(line.number - 1).text.trim() ? "\n" : "";
  const after = gap === "around" && line.number < doc.lines && doc.line(line.number + 1).text.trim() ? "\n" : "";
  const at = line.from + before.length;
  view.dispatch({
    changes: { from: line.from, to: line.to, insert: before + text + after },
    selection: { anchor: at + anchor, head: at + (head ?? anchor) },
    effects: closeSlash.of(null),
    annotations: isolateHistory.of("full"),
    userEvent: "input.complete",
    scrollIntoView: true,
  });
  item.then?.(view, at);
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

/**
 * 조합 중의 Enter: 편집기는 조합을 마치는 Enter를 키 묶음에 보내지 않는다(Safari는 조합이 끝난 직후의 Enter도).
 * 그래서 메뉴가 떠 있는데 Enter를 아무도 받지 않았으면 그 메뉴에 예약해 두고, 조합이 끝나면 골라진 항목을 넣는다(완료 조건 13: `/표` 조합 중 Enter).
 * 예약은 그 메뉴가 닫히거나 다른 메뉴가 뜨면 버린다. 넣은 뒤 같은 Enter를 떼기 전에 키가 한 번 더 오면(브라우저가 조합을 마치는 Enter를 다시 보내는 경우)
 * 줄이 바뀌지 않게 그 하나만 삼킨다. 뗀 뒤의 새 Enter, 누르고 있어 반복되는 Enter, 포커스를 잃었다 돌아온 뒤의 Enter는 그대로 둔다.
 * 편집기가 포커스를 잃으면 메뉴를 닫는다(메뉴 밖을 누르는 것은 SlashMenu가 본다).
 */
const slashInput = ViewPlugin.fromClass(
  class {
    /** 예약이 걸린 메뉴의 번호. 없으면 0. */
    pending = 0;
    timer = 0;
    /** Enter를 누르고 있다(떼면 false). */
    down = false;
    /** 조합이 끝난 뒤 넣었고 그때 누른 Enter를 아직 떼지 않았다. */
    held = false;
    constructor(readonly view: EditorView) {
      view.dom.addEventListener("keydown", this.swallow, true);
      view.dom.addEventListener("keyup", this.release, true);
      view.contentDOM.addEventListener("keydown", this.onKeyDown);
    }
    swallow = (e: KeyboardEvent) => {
      if (e.key !== "Enter") return;
      if (this.held && !e.isComposing && !e.repeat) {
        this.held = false;
        e.preventDefault();
        e.stopPropagation();
      }
      this.down = true;
    };
    release = (e: KeyboardEvent) => {
      if (e.key === "Enter") this.down = this.held = false;
    };
    onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Enter") return;
      const slash = this.view.state.field(slashField, false);
      if (!slash?.items.length) return;
      // 편집기의 키 처리가 끝난 뒤에 본다: 메뉴의 Enter가 받았으면 막혀 있고 메뉴는 닫혀 있다.
      this.schedule(() => {
        if (e.defaultPrevented || this.view.state.field(slashField, false)?.session !== slash.session) return;
        this.pending = slash.session;
        this.flush();
      });
    };
    schedule(run: () => void) {
      clearTimeout(this.timer);
      this.timer = window.setTimeout(run);
    }
    flush() {
      if (!this.pending || this.view.composing) return;
      const slash = this.view.state.field(slashField, false);
      const mine = slash?.session === this.pending;
      this.pending = 0;
      if (mine && pickSlash(this.view)) this.held = this.down;
    }
    update(update: ViewUpdate) {
      if (!this.pending) return;
      // 예약한 메뉴가 닫혔거나 다른 메뉴면 버린다.
      if (update.state.field(slashField, false)?.session !== this.pending) {
        this.pending = 0;
        clearTimeout(this.timer);
      } else if (!update.view.composing) this.schedule(() => this.flush());
    }
    destroy() {
      clearTimeout(this.timer);
      this.view.dom.removeEventListener("keydown", this.swallow, true);
      this.view.dom.removeEventListener("keyup", this.release, true);
      this.view.contentDOM.removeEventListener("keydown", this.onKeyDown);
    }
  },
  {
    eventHandlers: {
      blur(_e, view) {
        // 편집기 밖에서 뗀 키는 keyup이 오지 않는다: 키 상태를 비운다.
        this.down = this.held = false;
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
