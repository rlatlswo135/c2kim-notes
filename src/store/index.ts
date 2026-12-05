import { createMemoryStore, type MemoryStore } from "./memoryStore";
import { tauriStore } from "./tauriStore";
import type { NoteStore } from "./types";

export type { MemoryFolder, MemoryStore } from "./memoryStore";

export { errorKind, StoreError } from "./types";
export type { BodyHit, FileFormat, NoteFile, NoteStore, SearchResult, StoreErrorKind, TreeNode } from "./types";

const inTauri = "__TAURI_INTERNALS__" in window;

/** 브라우저(개발 서버)의 메모리 시드 저장소. 실제 앱이면 null. */
export const memoryStore: MemoryStore | null = inTauri
  ? null
  : createMemoryStore({ failSave: new URLSearchParams(location.search).has("failSave") });

/** 실제 앱이면 Rust 저장소, 브라우저(개발 서버)면 메모리 시드 저장소. */
export const store: NoteStore = memoryStore ?? tauriStore;

export const isBrowserMode = !inTauri;
