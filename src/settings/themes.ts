/**
 * 기본 제공 테마. 색은 `tokens.css`의 `[data-theme]` 블록에 있고 글꼴·크기는 모두 `밝음`과 같다.
 * `id`는 설정 파일의 `theme` 값이자 `data-theme`이다. Rust `settings::BUILTIN_THEMES`와 같은 이름들이다.
 */
export interface BuiltinTheme {
  id: string;
  label: string;
  group: "basic" | "combo";
  /** 어두운 쪽인지. `시스템 설정 따르기`는 그때 보이는 쪽을 따른다. */
  dark: boolean | null;
}

export const BUILTIN_THEMES: readonly BuiltinTheme[] = [
  { id: "light", label: "밝음", group: "basic", dark: false },
  { id: "dark", label: "어두움", group: "basic", dark: true },
  { id: "system", label: "시스템 설정 따르기", group: "basic", dark: null },
  { id: "sand", label: "모래", group: "combo", dark: false },
  { id: "dawn", label: "새벽", group: "combo", dark: false },
  { id: "plum", label: "매화", group: "combo", dark: false },
  { id: "ink", label: "먹", group: "combo", dark: true },
  { id: "deepsea", label: "심해", group: "combo", dark: true },
  { id: "forest", label: "숲", group: "combo", dark: true },
];

/** 기본 제공 테마의 이름인지(대소문자 무시). 내 테마 이름으로 쓸 수 없다. */
export function isBuiltinThemeName(name: string): boolean {
  return BUILTIN_THEMES.some((t) => t.id.toLowerCase() === name.toLowerCase());
}

export function builtinTheme(id: string): BuiltinTheme | undefined {
  return BUILTIN_THEMES.find((t) => t.id === id);
}
