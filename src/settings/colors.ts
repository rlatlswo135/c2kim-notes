/**
 * CSS 색을 `#rrggbb`로 읽는다. 기본 제공 테마의 색은 CSS에만 있으므로(tokens.css) 화면에 그려 본 값을 읽는다:
 * 숨긴 요소의 `color`로 변수를 풀고, 1px 캔버스에 칠해 sRGB로 바꾼다(oklch·color-mix도 같은 방식으로 읽힌다).
 */

let canvas: CanvasRenderingContext2D | null = null;

function paint(): CanvasRenderingContext2D | null {
  canvas ??= Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", {
    willReadFrequently: true,
  });
  return canvas;
}

/** 풀린 CSS 색(변수 없음)을 `#rrggbb`로. 읽히지 않으면 null. 투명도는 버린다. */
function toHex(resolved: string): string | null {
  const ctx = paint();
  if (!ctx || !CSS.supports("color", resolved)) return null;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = "#000";
  ctx.fillStyle = resolved;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
}

/** `within` 안에서 본 CSS 색(변수 포함)을 `#rrggbb`로. */
export function colorHex(value: string, within: Element = document.body): string | null {
  const probe = document.createElement("span");
  probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none";
  probe.style.color = value;
  if (!probe.style.color) return null;
  within.append(probe);
  const resolved = getComputedStyle(probe).color;
  probe.remove();
  return toHex(resolved);
}

const builtinCache = new Map<string, Map<string, string | null>>();

/** 기본 제공 테마(`data-theme`)에서 그 변수의 색. 테마의 값은 바뀌지 않으므로 기억해 둔다. */
export function builtinColor(theme: string, cssVar: string): string | null {
  let colors = builtinCache.get(theme);
  if (!colors) builtinCache.set(theme, (colors = new Map()));
  if (!colors.has(cssVar)) {
    const host = document.createElement("div");
    host.dataset.theme = theme;
    host.hidden = true;
    document.body.append(host);
    colors.set(cssVar, colorHex(`var(${cssVar})`, host));
    host.remove();
  }
  return colors.get(cssVar)!;
}
