import { blockIconElement } from "../components/blockIcons";

/*
 * 수식 블록과 다이어그램(S012)이 함께 쓰는 것: 그림 자리의 상태 줄. 그림 줄(S010)의 상태 줄(`cm-img-state`)과 같은 모양이고
 * 한 줄에서 말줄임으로 끝난다(editor.css). 클래스 이름은 styles/editor.css와 맞춘다.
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
