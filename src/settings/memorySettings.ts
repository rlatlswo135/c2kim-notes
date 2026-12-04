import { compareNames, isInvalidName, isSameName } from "../store/rules";
import { StoreError } from "../store/types";
import { isBuiltinThemeName } from "./themes";
import type { JsonObject, SettingsEdit, SettingsStore } from "./types";

/** 주소 값 `settingsFile=partial`: 테마 `어두움`, 강조색 `#ff0000`, 본문 글자 크기에 글자 `big`, 모르는 항목 하나. */
const PARTIAL: JsonObject = {
  theme: "dark",
  memo: "x",
  overrides: { "color.accent": "#ff0000", "editor.fontSize": "big" },
};

/** 주소 값 `themes=sample`: 내 테마 `종이`(종이 바탕 `#fdf6e3`, 본문 글자 크기 18). */
const SAMPLE_THEMES: Record<string, JsonObject> = {
  종이: { base: "light", values: { "color.surface": "#fdf6e3", "editor.fontSize": 18 } },
};

/**
 * 브라우저 모드(`pnpm dev`)의 설정 저장소. 메모리에 있어 새로고침하면 기본으로 돌아간다. 파일 열기·가져오기는 아무 일도 없다.
 * 주입: `settingsFile=broken`(읽을 수 없는 설정 파일), `settingsFile=partial`, `themes=sample`.
 */
export function createMemorySettings(params: URLSearchParams): SettingsStore {
  const injected = params.get("settingsFile");
  let file: JsonObject | "broken" | null = injected === "broken" ? "broken" : injected === "partial" ? clone(PARTIAL) : null;
  const themes = new Map<string, JsonObject | null>(
    params.get("themes") === "sample" ? Object.entries(clone(SAMPLE_THEMES)) : [],
  );

  return {
    async read() {
      if (file === "broken") throw new Error("JSON이 아닌 설정 파일(?settingsFile=broken)");
      return file && clone(file);
    },
    async update(edits) {
      if (file === "broken") throw new Error("읽을 수 없는 설정 파일은 덮어쓰지 않는다");
      const next = file ? clone(file) : {};
      for (const edit of edits) applyEdit(next, edit);
      file = next;
    },
    async reset(settings) {
      file = clone(settings);
    },
    async listThemes() {
      return [...themes]
        .map(([name, theme]) => ({ name, file: `${name}.json`, theme: theme && clone(theme) }))
        .sort((a, b) => compareNames(a.name, b.name));
    },
    async saveTheme(name, theme) {
      if (isInvalidName(name)) throw new StoreError("invalid", `쓸 수 없는 테마 이름: ${name}`);
      if (isBuiltinThemeName(name) || [...themes.keys()].some((n) => isSameName(n, name))) {
        throw new StoreError("exists", `같은 이름의 테마: ${name}`);
      }
      themes.set(name, clone(theme));
    },
    async deleteTheme(file) {
      if (!themes.delete(file.replace(/\.json$/, ""))) throw new StoreError("invalid", `없는 테마: ${file}`);
    },
    async importTheme() {
      return null;
    },
    async openSettingsFile() {},
    async openThemesFolder() {},
    onWindowFocus() {
      // 메모리의 설정은 밖에서 바뀌지 않는다.
      return () => {};
    },
  };
}

/** Rust `settings::apply`와 같은 규칙: 지나는 자리가 객체가 아니면 넣을 때는 객체로 바꾸고, 지울 때는 그대로 둔다. */
export function applyEdit(settings: JsonObject, edit: SettingsEdit) {
  const parents = edit.path.slice(0, -1);
  const last = edit.path[edit.path.length - 1];
  if (last === undefined) return;
  let object = settings;
  for (const name of parents) {
    const child = object[name];
    if (!isObject(child)) {
      if (edit.op === "remove") return;
      object[name] = {};
    }
    object = object[name] as JsonObject;
  }
  if (edit.op === "set") object[last] = edit.value;
  else delete object[last];
}

export function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clone<T>(value: T): T {
  return structuredClone(value);
}
