/**
 * 슬래시 메뉴·콜아웃 이름표·읽지 못한 그림의 아이콘(16px, 선 1.5px, 끝과 모서리 둥글게: Icons.tsx와 같은 규칙).
 * 메뉴는 React(`BlockIcon`)로, 편집기의 콜아웃 위젯은 DOM(`blockIconElement`)으로 그리므로 모양은 여기 한 곳에만 적는다.
 */

export type BlockIconName =
  | "table"
  | "code"
  | "fold"
  | "math"
  | "diagram"
  | "note"
  | "tip"
  | "important"
  | "warning"
  | "caution"
  | "date"
  | "h1"
  | "h2"
  | "h3"
  | "bullet"
  | "number"
  | "todo"
  | "quote"
  | "divider"
  | "image"
  | "imageOff";

/** 선(`line`), 채운 점(`dot`), 굵은 숫자(`text`). */
export type IconShape =
  | { kind: "line"; tag: "path" | "rect" | "circle"; attrs: Record<string, string | number> }
  | { kind: "dot"; cx: number; cy: number; r: number }
  | { kind: "text"; x: number; y: number; size: number; text: string };

const path = (d: string): IconShape => ({ kind: "line", tag: "path", attrs: { d } });
const dot = (cx: number, cy: number, r: number): IconShape => ({ kind: "dot", cx, cy, r });
const text = (x: number, y: number, size: number, value: string): IconShape => ({ kind: "text", x, y, size, text: value });
const heading = (n: string): IconShape[] => [path("M2 4v8M2 8h4.5M6.5 4v8"), text(11.75, 12, 7.5, n)];

export const BLOCK_ICONS: Record<BlockIconName, IconShape[]> = {
  table: [{ kind: "line", tag: "rect", attrs: { x: 1.75, y: 2.75, width: 12.5, height: 10.5, rx: 2 } }, path("M1.75 6.5h12.5M6.25 6.5v6.75")],
  code: [path("M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5")],
  // 아래를 보는 화살표와 제목 줄, 그 아래 들여 쓴 두 줄.
  fold: [path("M2.25 3.5l2.25 2.25L6.75 3.5"), path("M9.25 4.5h4.75M4.5 9h9.5M4.5 12.5h6")],
  // 합 기호(수식)와 이어진 두 상자(다이어그램).
  math: [path("M11.75 4.5V3H4.25l4.25 5-4.25 5h7.5v-1.5")],
  diagram: [
    { kind: "line", tag: "rect", attrs: { x: 1.75, y: 2, width: 6, height: 4.5, rx: 1.25 } },
    { kind: "line", tag: "rect", attrs: { x: 8.25, y: 9.5, width: 6, height: 4.5, rx: 1.25 } },
    path("M4.75 6.5v3.25a2 2 0 0 0 2 2h1.5"),
  ],
  note: [{ kind: "line", tag: "circle", attrs: { cx: 8, cy: 8, r: 6.25 } }, path("M8 7.5v3.75"), dot(8, 4.9, 0.9)],
  tip: [path("M5.75 10.6C4.7 9.8 4 8.55 4 7.1a4 4 0 0 1 8 0c0 1.45-.7 2.7-1.75 3.5v1.15h-4.5z"), path("M6.5 14.25h3")],
  important: [path("M2.75 3h10.5v7.75H8.6l-3.1 2.75v-2.75H2.75z"), path("M8 5.1v2.4"), dot(8, 9, 0.75)],
  warning: [path("M8 2.25l6.25 11H1.75z"), path("M8 6.5v3.25"), dot(8, 11.4, 0.85)],
  caution: [path("M8 1.5l6.5 6.5L8 14.5 1.5 8z"), path("M8 5v3.5"), dot(8, 10.75, 0.85)],
  date: [{ kind: "line", tag: "rect", attrs: { x: 1.75, y: 3.25, width: 12.5, height: 10.5, rx: 2 } }, path("M1.75 6.75h12.5M5 1.75v3M11 1.75v3")],
  h1: heading("1"),
  h2: heading("2"),
  h3: heading("3"),
  bullet: [dot(3, 4.5, 1), dot(3, 8, 1), dot(3, 11.5, 1), path("M6.5 4.5h7.5M6.5 8h7.5M6.5 11.5h7.5")],
  number: [text(3, 6.75, 6, "1"), text(3, 13.75, 6, "2"), path("M6.5 4.5h7.5M6.5 11.5h7.5")],
  todo: [{ kind: "line", tag: "rect", attrs: { x: 2.75, y: 2.75, width: 10.5, height: 10.5, rx: 2 } }, path("M5.25 8.25l1.9 1.9 3.6-4")],
  quote: [path("M3 3.5v9"), path("M6.5 5h7.5M6.5 8h7.5M6.5 11h4.5")],
  divider: [path("M2 8h12")],
  image: [{ kind: "line", tag: "rect", attrs: { x: 1.75, y: 2.75, width: 12.5, height: 10.5, rx: 2 } }, path("M2 11l3.25-3 2.75 2.5 2.25-2 3.75 3.25"), dot(10.25, 5.75, 1)],
  // 오른쪽 위가 열린 그림 틀에 ×(틀에 ×만 넣으면 `닫기`로 읽힌다).
  imageOff: [path("M6.5 2.75H3.75a2 2 0 0 0-2 2v6.5a2 2 0 0 0 2 2h8.5a2 2 0 0 0 2-2V9"), path("M1.75 10.75l3-2.75 2.5 2.25"), path("M10 2l4.5 4.5M14.5 2L10 6.5")],
};

const SVG_NS = "http://www.w3.org/2000/svg";

/** 접는 글의 여닫기 화살표(12px, `svg.chev`): 목록의 폴더 화살표(Icons.tsx의 `ChevronIcon`)와 같은 그림을 편집기 위젯용 DOM으로. */
export function chevronElement(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "chev");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "M4 2l4 4-4 4");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.5");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}

/** 편집기 위젯 안에 넣을 아이콘(`svg.ico`, 화면 낭독기에는 읽히지 않는다). */
export function blockIconElement(name: BlockIconName): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "ico");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  for (const shape of BLOCK_ICONS[name]) {
    let el: SVGElement;
    if (shape.kind === "line") {
      el = document.createElementNS(SVG_NS, shape.tag);
      for (const [k, v] of Object.entries(shape.attrs)) el.setAttribute(k, String(v));
      el.setAttribute("fill", "none");
      el.setAttribute("stroke", "currentColor");
      el.setAttribute("stroke-width", "1.5");
      el.setAttribute("stroke-linecap", "round");
      el.setAttribute("stroke-linejoin", "round");
    } else if (shape.kind === "dot") {
      el = document.createElementNS(SVG_NS, "circle");
      el.setAttribute("cx", String(shape.cx));
      el.setAttribute("cy", String(shape.cy));
      el.setAttribute("r", String(shape.r));
      el.setAttribute("fill", "currentColor");
    } else {
      el = document.createElementNS(SVG_NS, "text");
      el.setAttribute("x", String(shape.x));
      el.setAttribute("y", String(shape.y));
      el.setAttribute("font-size", String(shape.size));
      el.setAttribute("font-weight", "700");
      el.setAttribute("text-anchor", "middle");
      el.setAttribute("fill", "currentColor");
      el.textContent = shape.text;
    }
    svg.append(el);
  }
  return svg;
}
