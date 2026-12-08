import type { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { blockIconElement } from "../components/blockIcons";

/*
 * 수식 블록과 다이어그램(S012)이 함께 쓰는 것: 그림 자리의 상태 줄(그림 줄(S010)의 `cm-img-state`와 같은 모양이고 한 줄에서 말줄임으로 끝난다),
 * 고치는 동안의 오류 한 줄, 그림을 누르거나 ↑·↓로 원문에 들어가기. 클래스 이름은 styles/editor.css와 맞춘다.
 */

/** 그리지 못했다: 경고 아이콘 · 굵은 문구 · 이유 한 줄. */
export function failState(title: string, reason: string): HTMLElement {
  const box = document.createElement("div");
  box.className = "cm-img-state is-fail";
  const text = document.createElement("span");
  text.className = "cm-img-text";
  const head = document.createElement("span");
  head.className = "cm-img-title";
  head.textContent = title;
  text.append(head, reason);
  box.append(blockIconElement("warning"), text);
  return box;
}

/** 고치는 동안의 오류 한 줄(남은 그림 아래): 경고 아이콘 · 이유. 제목 문구는 없다(그림이 남아 있어 무엇의 오류인지 분명하다). */
export function editNote(reason: string): HTMLElement {
  const note = document.createElement("div");
  note.className = "cm-fig-note";
  const text = document.createElement("span");
  text.textContent = reason;
  note.append(blockIconElement("warning"), text);
  return note;
}

/** 누르면(그림·오류 안내·그리는 중 표시 어디든) 커서를 `entry`가 정한 원문 자리에 놓아 원문을 드러낸다. 위젯 자리(`posAtDOM`)로 블록을 찾는다. */
export function enterOnPress(block: HTMLElement, view: EditorView, entry: (state: EditorState, pos: number) => number | null) {
  block.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const to = entry(view.state, view.posAtDOM(block));
    if (to !== null) view.dispatch({ selection: { anchor: to } });
    view.focus();
  });
}

/**
 * ↑·↓로 위아래 줄에서 원문이 그림으로 가려진 블록에 들어오기: 블록 위젯 앞뒤에서 편집기의 위아래 이동은 어느 줄에 놓일지 정해져 있지 않다.
 * 바로 아래(↓) 줄이 그런 블록의 여는 줄이거나 바로 위(↑) 줄이 닫는 줄이면, 그 줄에 같은 칸 위치(줄이 짧으면 끝)로 커서를 놓는다(원문이 드러난다).
 * `hiddenAt`은 그 줄(번호)이 든 가려진 블록의 첫 줄·끝 줄 번호다. 긴 줄이 여러 줄로 넘어간 안에서의 이동은 그대로 둔다(표의 `enterTable`과 같은 방식).
 */
export function enterHidden(forward: boolean, hiddenAt: (state: EditorState, line: number) => { first: number; last: number } | null) {
  return (view: EditorView) => {
    const { state } = view;
    const sel = state.selection;
    if (sel.ranges.length > 1 || !sel.main.empty) return false;
    const line = state.doc.lineAt(sel.main.head);
    const next = forward ? line.number + 1 : line.number - 1;
    if (next < 1 || next > state.doc.lines) return false;
    const block = hiddenAt(state, next);
    if (!block || (forward ? block.first : block.last) !== next) return false;
    if (state.doc.lineAt(view.moveVertically(sel.main, forward).head).number === line.number) return false;
    const target = state.doc.line(next);
    view.dispatch({ selection: { anchor: target.from + Math.min(sel.main.head - line.from, target.length) }, scrollIntoView: true, userEvent: "select" });
    return true;
  };
}
