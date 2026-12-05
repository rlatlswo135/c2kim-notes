/**
 * 바꿀 수 있는 항목 한 표: 파일의 이름, 화면의 이름, 검사, 걸리는 CSS 변수. 설정 화면·예시 글·파일이 이 표를 함께 쓴다.
 * 기본값(테마의 값)은 CSS에 있다(tokens.css). 숫자·굵기의 기본값은 모든 기본 제공 테마가 같아 여기에도 적는다.
 */

export type Weight = "normal" | "medium" | "bold";
export type SettingValue = string | number;

interface Base {
  key: string;
  label: string;
  /** 값이 걸리는 CSS 변수. */
  cssVar: string;
}

export type SettingItem = Base &
  (
    | { type: "color" }
    /** 비워 두면 다른 색을 따른다(`follows`: `눌린 바탕을 따름`). */
    | { type: "followColor"; follows: string }
    /** 설치된 글꼴 이름(쉼표로 여럿). 없으면 `fallback`으로 보인다. `hint`는 비어 있을 때 보이는 글자. */
    | { type: "font"; fallback: string; hint: string }
    | { type: "number"; min: number; max: number; step: number; unit: string; fallback: number; css: (n: number) => string }
    | { type: "weight"; fallback: Weight }
  );

const BODY_FONTS = `"SUIT Variable", ui-sans-serif, system-ui, -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif`;
const MONO_FONTS = `ui-monospace, "SF Mono", Menlo, Consolas, monospace`;
const px = (n: number) => `${n}px`;
const em = (n: number) => `${n}em`;
const times = (n: number) => `calc(var(--editor-font-size) * ${n})`;

const color = (key: string, label: string, cssVar: string): SettingItem => ({ key, label, cssVar, type: "color" });
const follow = (key: string, label: string, cssVar: string, follows: string): SettingItem => ({
  key,
  label,
  cssVar,
  type: "followColor",
  follows,
});
const heading = (n: 1 | 2 | 3 | 4, size: number): SettingItem[] => {
  const name = n === 4 ? "헤딩 4~6" : `헤딩 ${n}`;
  return [
    { key: `heading.h${n}.size`, label: `${name} 크기`, cssVar: `--editor-h${n}-size`, type: "number", min: 0.8, max: 3, step: 0.05, unit: "배", fallback: size, css: times },
    { key: `heading.h${n}.weight`, label: `${name} 굵기`, cssVar: `--editor-h${n}-weight`, type: "weight", fallback: "bold" },
  ];
};

/** `화면` 묶음의 색(11). */
export const SCREEN_COLORS: SettingItem[] = [
  color("color.bg", "틀 바탕", "--color-bg"),
  color("color.surface", "종이 바탕", "--color-surface"),
  color("color.surface2", "눌린 바탕", "--color-surface-2"),
  color("color.border", "테두리", "--color-border"),
  color("color.text", "글자", "--color-text"),
  color("color.text2", "보조 글자", "--color-text-2"),
  color("color.text3", "흐린 글자", "--color-text-3"),
  color("color.accent", "강조색", "--color-accent"),
  color("color.accentText", "강조색 위의 글자", "--color-accent-text"),
  color("color.accentSoft", "선택 바탕", "--color-accent-soft"),
  color("color.danger", "위험색", "--color-danger"),
];

/** `글` 묶음의 구역 다섯. */
export const TEXT_SECTIONS: { id: string; title: string; items: SettingItem[] }[] = [
  {
    id: "body",
    title: "본문",
    items: [
      { key: "font.body", label: "글꼴", cssVar: "--font-body", type: "font", fallback: BODY_FONTS, hint: "SUIT Variable" },
      { key: "editor.fontSize", label: "글자 크기", cssVar: "--editor-font-size", type: "number", min: 10, max: 32, step: 1, unit: "px", fallback: 16, css: px },
      { key: "editor.leading", label: "줄간격", cssVar: "--editor-leading", type: "number", min: 1, max: 2.5, step: 0.1, unit: "", fallback: 1.7, css: String },
      { key: "editor.letterSpacing", label: "자간", cssVar: "--editor-letter-spacing", type: "number", min: -0.05, max: 0.2, step: 0.01, unit: "em", fallback: 0, css: em },
      { key: "editor.measure", label: "글 폭", cssVar: "--editor-measure", type: "number", min: 40, max: 120, step: 1, unit: "글자", fallback: 68, css: (n) => `${n}ch` },
      { key: "editor.padX", label: "좌우 여백", cssVar: "--editor-pad-x", type: "number", min: 0, max: 96, step: 4, unit: "px", fallback: 48, css: px },
      follow("color.lineActive", "커서 줄 띠", "--color-line-active", "눌린 바탕을 따름"),
      follow("color.mark", "원문 기호", "--color-mark", "보조 글자를 따름"),
    ],
  },
  {
    id: "heading",
    title: "헤딩",
    items: [
      { key: "font.heading", label: "글꼴", cssVar: "--font-heading", type: "font", fallback: "var(--font-body)", hint: "본문 글꼴을 따름" },
      follow("heading.color", "글자색", "--heading-color", "글자를 따름"),
      { key: "heading.letterSpacing", label: "자간", cssVar: "--heading-letter-spacing", type: "number", min: -0.05, max: 0.2, step: 0.01, unit: "em", fallback: 0, css: em },
      ...heading(1, 1.5),
      ...heading(2, 1.25),
      ...heading(3, 1.125),
      ...heading(4, 1),
    ],
  },
  {
    id: "code",
    title: "코드",
    items: [
      { key: "font.mono", label: "글꼴", cssVar: "--font-mono", type: "font", fallback: MONO_FONTS, hint: "ui-monospace" },
      { key: "code.blockSize", label: "코드블록 글자 크기", cssVar: "--code-block-size", type: "number", min: 10, max: 32, step: 1, unit: "px", fallback: 14, css: px },
      { key: "code.inlineSize", label: "인라인 코드 글자 크기", cssVar: "--code-inline-size", type: "number", min: 10, max: 32, step: 1, unit: "px", fallback: 14, css: px },
      follow("color.codeBg", "바탕", "--color-code-bg", "눌린 바탕을 따름"),
    ],
  },
  {
    id: "quote",
    title: "인용·링크",
    items: [
      follow("quote.color", "인용 글자색", "--quote-color", "보조 글자를 따름"),
      follow("color.quoteLine", "인용 선", "--color-quote-line", "테두리를 따름"),
      follow("color.linkLine", "링크 밑줄 색", "--color-link-line", "강조색을 따름"),
      { key: "link.underline", label: "링크 밑줄 굵기", cssVar: "--link-underline", type: "number", min: 0, max: 4, step: 1, unit: "px", fallback: 2, css: px },
      follow("strike.color", "취소선 글자색", "--strike-color", "보조 글자를 따름"),
    ],
  },
  {
    // 표·콜아웃(S009)은 색과 밀도만 바꾼다. 모양(선·면·모서리)은 고정이다.
    id: "table",
    title: "표·콜아웃",
    items: [
      follow("callout.note.color", "참고 색", "--callout-note", "보조 글자를 따름"),
      follow("callout.tip.color", "팁 색", "--callout-tip", "강조색을 따름"),
      follow("callout.important.color", "중요 색", "--callout-important", "강조색을 따름"),
      follow("callout.warning.color", "주의 색", "--callout-warning", "위험색을 따름"),
      follow("callout.caution.color", "경고 색", "--callout-caution", "위험색을 따름"),
      { key: "callout.tint", label: "콜아웃 바탕 진하기", cssVar: "--callout-tint", type: "number", min: 0, max: 40, step: 1, unit: "%", fallback: 12, css: (n) => `${n}%` },
      follow("table.head.bg", "표 머리 줄 바탕", "--table-head-bg", "눌린 바탕을 따름"),
      follow("table.line", "표 선", "--table-line", "테두리를 따름"),
      // 위아래 여백이다. 좌우 여백(--table-pad-x)은 늘 4px 더 넓게 따라간다(tokens.css).
      { key: "table.pad", label: "표 칸 여백", cssVar: "--table-pad-y", type: "number", min: 2, max: 24, step: 1, unit: "px", fallback: 8, css: px },
    ],
  },
];

export const ALL_ITEMS: SettingItem[] = [...SCREEN_COLORS, ...TEXT_SECTIONS.flatMap((s) => s.items)];
const BY_KEY = new Map(ALL_ITEMS.map((item) => [item.key, item]));

export function settingItem(key: string): SettingItem | undefined {
  return BY_KEY.get(key);
}

const WEIGHTS: Record<Weight, string> = { normal: "var(--weight-normal)", medium: "var(--weight-medium)", bold: "var(--weight-bold)" };

/** 그 항목에 쓸 수 있는 값인지. 색은 CSS 색으로 읽히는 글자, 숫자는 범위 안, 글꼴은 CSS 글꼴 목록으로 읽히는 글자. */
export function isValidValue(item: SettingItem, value: unknown): value is SettingValue {
  switch (item.type) {
    case "color":
    case "followColor":
      return typeof value === "string" && value.trim() !== "" && CSS.supports("color", value);
    case "font":
      return typeof value === "string" && value.trim() !== "" && CSS.supports("font-family", value);
    case "number":
      return typeof value === "number" && Number.isFinite(value) && value >= item.min && value <= item.max;
    case "weight":
      return typeof value === "string" && value in WEIGHTS;
  }
}

/** 검사를 지난 값의 CSS 값. 글꼴은 없을 때를 위해 기본 글꼴을 뒤에 붙인다. */
export function cssValue(item: SettingItem, value: SettingValue): string {
  switch (item.type) {
    case "color":
    case "followColor":
      return String(value);
    case "font":
      return `${value}, ${item.fallback}`;
    case "number":
      return item.css(Number(value));
    case "weight":
      return WEIGHTS[value as Weight];
  }
}

/** 파일의 값 묶음(`overrides`·테마의 `values`)에서 아는 항목의 쓸 수 있는 값만 고른다. 나머지는 무시한다(파일에는 남는다). */
export function validValues(values: unknown): Record<string, SettingValue> {
  const valid: Record<string, SettingValue> = {};
  if (typeof values !== "object" || values === null || Array.isArray(values)) return valid;
  for (const [key, value] of Object.entries(values)) {
    const item = BY_KEY.get(key);
    if (item && isValidValue(item, value)) valid[key] = value;
  }
  return valid;
}
