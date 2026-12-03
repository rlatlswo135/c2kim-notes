import {
  baseName,
  compareNames,
  isHidden,
  isInvalidName,
  isSameName,
  joinPath,
  newFolderName,
  newNoteFileName,
  noteFileName,
  noteStem,
  parentDir,
  remapPath,
} from "./rules";
import { SEED_DIRS, SEED_FILES } from "./seed";
import { StoreError, type NoteStore, type TreeNode } from "./types";

const LF = { crlf: false, bom: false };
const SAVE_DELAY_MS = 500;
/** 이름 바꾸기·이동도 실제 앱처럼 잠깐 걸린다. 그동안 입력해도 내용을 잃지 않는지 볼 수 있다. */
const MOVE_DELAY_MS = 200;

/**
 * Tauri 없이 브라우저로 화면을 열 때 쓰는 메모리 저장소. 실제 앱과 같은 정렬·숨김·새 이름 규칙을 따른다.
 * `failSave`면 저장이 늘 실패한다(`?failSave=1`).
 */
export function createMemoryStore({ failSave = false } = {}): NoteStore {
  const dirs = new Set(SEED_DIRS);
  const files = new Map(Object.entries(SEED_FILES));

  function childrenOf(dir: string): TreeNode[] {
    const folders: TreeNode[] = [];
    const notes: TreeNode[] = [];
    for (const d of dirs) {
      const name = d.slice(dir ? dir.length + 1 : 0);
      if (parentDir(d) !== dir || isHidden(name)) continue;
      folders.push({ kind: "folder", name, path: d, children: childrenOf(d) });
    }
    for (const f of files.keys()) {
      const fileName = f.slice(dir ? dir.length + 1 : 0);
      const stem = noteStem(fileName);
      if (parentDir(f) !== dir || isHidden(fileName) || stem === null) continue;
      notes.push({ kind: "note", name: stem, path: f });
    }
    const byName = (a: TreeNode, b: TreeNode) => compareNames(a.name, b.name);
    return [...folders.sort(byName), ...notes.sort(byName)];
  }

  function noteFile(path: string): string {
    if (!files.has(path) || noteStem(path.slice(path.lastIndexOf("/") + 1)) === null) {
      throw new Error(`노트가 아닌 경로: ${path}`);
    }
    return path;
  }

  /** 만들기·옮기기의 목적지로 쓸 수 있는 폴더: 최상위("")나 숨김이 아닌 폴더(Rust `resolve`와 같은 규칙). */
  function isVisibleDir(dir: string): boolean {
    return dir === "" || (dirs.has(dir) && !dir.split("/").some(isHidden));
  }

  /** 이름 바꾸기·이동의 대상: 숨김이 아닌 폴더나 노트. */
  function entry(path: string): "folder" | "note" {
    if (path && !path.split("/").some(isHidden)) {
      if (dirs.has(path)) return "folder";
      if (files.has(path) && noteStem(baseName(path)) !== null) return "note";
    }
    throw new StoreError("invalid", `없거나 바꿀 수 없는 항목: ${path}`);
  }

  /** `dir` 바로 아래에 `name`과 같은 이름(숨김·노트가 아닌 파일 포함)이 있는지. `except`는 자기 자신이다. */
  function nameTaken(dir: string, name: string, except?: string): boolean {
    return [...dirs, ...files.keys()].some((p) => parentDir(p) === dir && p !== except && isSameName(baseName(p), name));
  }

  /** `from`과 그 아래 모든 항목의 경로를 `to`로 바꾼다. */
  function relocate(from: string, to: string) {
    for (const d of [...dirs]) {
      const next = remapPath(d, from, to);
      if (next !== null) {
        dirs.delete(d);
        dirs.add(next);
      }
    }
    for (const [f, content] of [...files]) {
      const next = remapPath(f, from, to);
      if (next !== null) {
        files.delete(f);
        files.set(next, content);
      }
    }
  }

  return {
    async listTree() {
      return childrenOf("");
    },
    async readNote(path) {
      return { content: files.get(noteFile(path))!, format: LF };
    },
    async writeNote(path, content) {
      noteFile(path);
      await new Promise((r) => setTimeout(r, SAVE_DELAY_MS));
      if (failSave) throw new Error("저장 실패(?failSave=1)");
      files.set(path, content);
    },
    async createNote(dir) {
      if (!isVisibleDir(dir)) throw new StoreError("invalid", `없거나 숨긴 폴더: ${dir}`);
      const name = newNoteFileName((n) => files.has(joinPath(dir, n)));
      const path = joinPath(dir, name);
      files.set(path, "");
      return path;
    },
    async createFolder(dir) {
      if (!isVisibleDir(dir)) throw new StoreError("invalid", `없거나 숨긴 폴더: ${dir}`);
      const path = joinPath(dir, newFolderName((n) => nameTaken(dir, n)));
      dirs.add(path);
      return path;
    },
    async rename(path, name) {
      const kind = entry(path);
      if (isInvalidName(name)) throw new StoreError("invalid", `쓸 수 없는 이름: ${name}`);
      const oldName = baseName(path);
      const newName = kind === "folder" ? name : noteFileName(name, oldName);
      const to = joinPath(parentDir(path), newName);
      if (newName === oldName) return path;
      await new Promise((r) => setTimeout(r, MOVE_DELAY_MS));
      if (nameTaken(parentDir(path), newName, path)) throw new StoreError("exists", `같은 이름: ${newName}`);
      relocate(path, to);
      return to;
    },
    async move(path, dir) {
      entry(path);
      if (!isVisibleDir(dir) || dir === parentDir(path) || remapPath(dir, path, "") !== null) {
        throw new StoreError("invalid", `옮길 수 없는 곳: ${path} → ${dir}`);
      }
      await new Promise((r) => setTimeout(r, MOVE_DELAY_MS));
      if (nameTaken(dir, baseName(path))) throw new StoreError("exists", `같은 이름: ${baseName(path)}`);
      const to = joinPath(dir, baseName(path));
      relocate(path, to);
      return to;
    },
  };
}
