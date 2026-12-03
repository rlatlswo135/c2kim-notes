import { createMemoryStore } from "./memoryStore";
import { tauriStore } from "./tauriStore";
import type { NoteStore } from "./types";

export { errorKind, StoreError } from "./types";
export type { FileFormat, NoteFile, NoteStore, StoreErrorKind, TreeNode } from "./types";

const inTauri = "__TAURI_INTERNALS__" in window;

/** 실제 앱이면 Rust 저장소, 브라우저(개발 서버)면 메모리 시드 저장소. */
export const store: NoteStore = inTauri
  ? tauriStore
  : createMemoryStore({ failSave: new URLSearchParams(location.search).has("failSave") });

export const isBrowserMode = !inTauri;
