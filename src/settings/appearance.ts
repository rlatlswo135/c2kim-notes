import { builtinColor, colorHex } from "./colors";
import { cssValue, settingItem, validValues, type SettingValue } from "./schema";
import { builtinTheme } from "./themes";
import type { JsonObject, ThemeFile } from "./types";

export type SidePosition = "left" | "right";

/** 설정 파일에서 읽어 쓰는 것. 값이 이상한 항목은 빠져 있다(파일에는 남는다). */
export interface Settings {
  /** 고른 테마: 기본 제공 테마의 `id` 또는 내 테마의 이름. */
  theme: string;
  sidePosition: SidePosition;
  /** 테마 위에 덮어쓴 값. */
  overrides: Record<string, SettingValue>;
}

export const DEFAULT_SETTINGS: Settings = { theme: "light", sidePosition: "left", overrides: {} };

export function parseSettings(file: JsonObject | null): Settings {
  if (!file) return DEFAULT_SETTINGS;
  return {
    theme: typeof file.theme === "string" && file.theme !== "" ? file.theme : "light",
    sidePosition: file.sidePosition === "right" ? "right" : "left",
    overrides: validValues(file.overrides),
  };
}

/** 내 테마 파일의 뜻. `base`가 `light`·`dark`가 아니면 `light`. */
export interface Theme {
  base: "light" | "dark";
  values: Record<string, SettingValue>;
}

export function parseTheme(file: JsonObject): Theme {
  return { base: file.base === "dark" ? "dark" : "light", values: validValues(file.values) };
}

/**
 * 그 이름의 테마로 쓰는 파일. 같은 이름의 파일이 여럿이면(대소문자를 가리는 볼륨의 `Bold.json`·`Bold.JSON`)
 * `이름.json`, 없으면 목록 순으로 앞의 것이다. 나머지는 목록에 '같은 이름'으로 보이고 쓰이지 않는다.
 */
export function themeFileFor(themes: ThemeFile[], name: string): ThemeFile | undefined {
  const named = themes.filter((t) => t.name === name);
  return named.find((t) => t.file === `${name}.json`) ?? named[0];
}

/** 화면에 거는 것: `.app`의 `data-theme`와 인라인 변수. */
export interface Appearance {
  /** 기본 제공 테마의 `id`(시스템 설정 따르기는 그때 보이는 쪽, 내 테마는 그 `base`). */
  dataTheme: string;
  /** 지금 테마의 값(내 테마의 값). 덮어쓴 값은 들어 있지 않다. */
  themeValues: Record<string, SettingValue>;
  vars: Record<string, string>;
}

/**
 * 고른 테마와 덮어쓴 값을 화면에 걸 모습으로 바꾼다. 고른 내 테마가 없거나 읽을 수 없으면 `밝음`으로 보인다(설정은 그대로).
 * 강조색이 바탕 테마의 강조색과 다르면 마우스를 올린 색·포커스 테두리 색이 그 강조색을 따라온다(옛 색으로 남지 않게).
 */
export function resolveAppearance(settings: Settings, themes: ThemeFile[], systemDark: boolean): Appearance {
  let dataTheme = "light";
  let themeValues: Record<string, SettingValue> = {};
  const builtin = builtinTheme(settings.theme);
  if (builtin) {
    dataTheme = builtin.id === "system" ? (systemDark ? "dark" : "light") : builtin.id;
  } else {
    const file = themeFileFor(themes, settings.theme)?.theme;
    if (file) {
      const theme = parseTheme(file);
      dataTheme = theme.base;
      themeValues = theme.values;
    }
  }

  const values = { ...themeValues, ...settings.overrides };
  const vars: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    const item = settingItem(key)!;
    vars[item.cssVar] = cssValue(item, value);
  }
  const accent = values["color.accent"];
  if (accent !== undefined && colorHex(String(accent)) !== builtinColor(dataTheme, "--color-accent")) {
    vars["--color-accent-hover"] = "color-mix(in oklab, var(--color-accent) 85%, var(--color-text))";
    vars["--color-focus"] = "var(--color-accent)";
  }
  return { dataTheme, themeValues, vars };
}
