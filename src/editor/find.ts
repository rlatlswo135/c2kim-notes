import { StateEffect, StateField, type EditorState, type Text } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { findAll } from "../store/search";

/**
 * 노트 안 찾기의 상태: 찾을 말(searchNeedle의 결과), 문서 전체의 일치, 지금 것(없으면 -1), 지금 것을 정한 기준 자리.
 * 막대가 닫혀 있으면 null.
 */
export interface FindState {
  needle: string;
  matches: { from: number; to: number }[];
  current: number;
  /** 지금 것이 없을 때 일치가 새로 생기면 이 자리에서 아래로 처음 만나는 것이 지금 것이다(막대를 열 때 커서가 있던 자리). */
  origin: number;
}

/** 찾을 말을 바꾼다. 지금 것은 `origin`(커서가 있던 자리)에서 아래로 처음 만나는 일치, 없으면 문서의 첫 일치. */
export const setFind = StateEffect.define<{ needle: string; origin: number }>();
/** 다음(1)·이전(-1)으로. 끝에서 처음으로 돈다. */
export const stepFind = StateEffect.define<1 | -1>();
export const closeFind = StateEffect.define<null>();

/** 일치한 곳이 찾기 막대(41px)에 가리지 않게 남기는 위쪽 여유. */
const FIND_BAR_SPACE = 41 + 16;

function matchesIn(doc: Text, needle: string): { from: number; to: number }[] {
  const found: { from: number; to: number }[] = [];
  if (!needle) return found;
  let pos = 0;
  for (const iter = doc.iterLines(); !iter.next().done; ) {
    for (const m of findAll(iter.value, needle)) found.push({ from: pos + m.from, to: pos + m.to });
    pos += iter.value.length + 1;
  }
  return found;
}

/** `pos`에서 아래로 처음 만나는 일치의 차례. 없으면 첫 일치(일치가 없으면 -1). */
function firstFrom(matches: { from: number }[], pos: number): number {
  if (matches.length === 0) return -1;
  const at = matches.findIndex((m) => m.from >= pos);
  return at < 0 ? 0 : at;
}

export const findField = StateField.define<FindState | null>({
  create: () => null,
  update(find, tr) {
    for (const e of tr.effects) {
      if (e.is(closeFind)) return null;
      if (e.is(setFind)) {
        const matches = matchesIn(tr.state.doc, e.value.needle);
        find = { needle: e.value.needle, matches, current: firstFrom(matches, e.value.origin), origin: e.value.origin };
      } else if (e.is(stepFind) && find && find.matches.length > 0) {
        const n = find.matches.length;
        find = { ...find, current: (find.current + e.value + n) % n };
      }
    }
    if (find && tr.docChanged) {
      // 본문을 고치면 일치를 다시 모은다. 지금 것은 (고친 뒤의) 앞의 지금 것 자리에서 아래로 처음 만나는 일치다.
      // 앞에 지금 것이 없었으면(일치가 없었으면) 기준 자리에서 찾는다: 일치가 새로 생겨도 지금 것이 정해진다.
      const origin = tr.changes.mapPos(find.origin, -1);
      const at = find.current < 0 ? origin : tr.changes.mapPos(find.matches[find.current].from, -1);
      const matches = matchesIn(tr.state.doc, find.needle);
      find = { ...find, matches, current: firstFrom(matches, at), origin };
    }
    return find;
  },
  provide: (field) => [
    EditorView.decorations.from(field, (find) => {
      if (!find || find.matches.length === 0) return Decoration.none;
      return Decoration.set(
        find.matches.map((m, i) =>
          Decoration.mark({ class: i === find.current ? "cm-searchMatch cm-searchMatch-selected" : "cm-searchMatch" }).range(
            m.from,
            m.to,
          ),
        ),
      );
    }),
    EditorView.scrollMargins.of((view) => (view.state.field(field) ? { top: FIND_BAR_SPACE } : null)),
  ],
});

/** 지금 것의 자리. 없으면 null. */
export function currentMatch(state: EditorState): { from: number; to: number } | null {
  const find = state.field(findField, false);
  return find && find.current >= 0 ? find.matches[find.current] : null;
}
