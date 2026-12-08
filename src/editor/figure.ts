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
