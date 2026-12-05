import { createMemorySettings } from "./memorySettings";
import { tauriSettings } from "./tauriSettings";
import type { SettingsStore } from "./types";

export type { JsonObject, SettingsEdit, SettingsStore, ThemeFile } from "./types";

/** 실제 앱이면 Rust(노트 폴더의 `.mindleaf`), 브라우저(개발 서버)면 메모리. */
export const settingsStore: SettingsStore =
  "__TAURI_INTERNALS__" in window ? tauriSettings : createMemorySettings(new URLSearchParams(location.search));
