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
  TRASH_DIR,
  trashFileName,
} from "./rules";
import { ATTACHMENTS_DIR, attachmentStem, imageExt, imageMime, MAX_IMAGE_BYTES } from "./images";
import { searchNotes, treeNotes } from "./search";
import { SEED_DIRS, SEED_FILES, SEED_IMAGES } from "./seed";
import { StoreError, type NoteStore, type TreeNode } from "./types";

const LF = { crlf: false, bom: false };
const SAVE_DELAY_MS = 500;
/** 이름 바꾸기·이동도 실제 앱처럼 잠깐 걸린다. 그동안 입력해도 내용을 잃지 않는지 볼 수 있다. */
const MOVE_DELAY_MS = 200;

/** 메모리 노트 폴더의 내용(폴더 경로들과 파일 경로 → 내용). */
export interface MemoryFolder {
  dirs: Set<string>;
  files: Map<string, string>;
}

/** 브라우저 모드의 저장소. 가짜 연결이 노트 폴더를 저장소 폴더로 갈아 끼울 수 있다. */
export interface MemoryStore extends NoteStore {
  /** 지금 노트 폴더 내용의 복사본. */
  folder(): MemoryFolder;
  /** 노트 폴더를 `folder`로 바꾼다(그 뒤의 읽기·쓰기는 새 폴더에). */
  useFolder(folder: MemoryFolder): void;
}

/**
 * Tauri 없이 브라우저로 화면을 열 때 쓰는 메모리 저장소. 실제 앱과 같은 정렬·숨김·새 이름 규칙을 따른다.
 * `failSave`면 저장이 늘 실패한다(`?failSave=1`).
 */
export function createMemoryStore({ failSave = false } = {}): MemoryStore {
  let dirs = new Set(SEED_DIRS);
  let files = new Map(Object.entries(SEED_FILES));
  /** 그림(노트 폴더 기준 경로 → 바이트). 노트와 다른 자리라 목록·검색에 섞이지 않는다. 가짜 연결이 노트 폴더를 바꿔도 그대로다. */
  const images = new Map(
    Object.entries(SEED_IMAGES).map(([path, base64]) => [path, Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))]),
  );

  /** `dir` 아래의 트리. 경로는 `base`(휴지통이면 `.trash/`) 뒤의 상대 경로다. */
  function childrenOf(dir: string, base = ""): TreeNode[] {
    const folders: TreeNode[] = [];
    const notes: TreeNode[] = [];
    for (const d of dirs) {
      const name = d.slice(dir ? dir.length + 1 : 0);
      if (parentDir(d) !== dir || isHidden(name)) continue;
      folders.push({ kind: "folder", name, path: d.slice(base.length), children: childrenOf(d, base) });
    }
    for (const f of files.keys()) {
      const fileName = f.slice(dir ? dir.length + 1 : 0);
      const stem = noteStem(fileName);
      if (parentDir(f) !== dir || isHidden(fileName) || stem === null) continue;
      notes.push({ kind: "note", name: stem, path: f.slice(base.length) });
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

  /** 휴지통 바로 아래의 폴더나 노트(`name`은 숨김이 아닌 한 조각)의 실제 경로. Rust `trash_item`과 같은 규칙. */
  function trashItem(name: string): string {
    const path = `${TRASH_DIR}/${name}`;
    if (name && !name.includes("/") && !isHidden(name)) {
      if (dirs.has(path) || (files.has(path) && noteStem(name) !== null)) return path;
    }
    throw new StoreError("invalid", `휴지통에 없는 항목: ${name}`);
  }

  /** `path`와 그 아래 모든 항목을 지운다. */
  function removeAll(path: string) {
    for (const d of [...dirs]) if (remapPath(d, path, "") !== null) dirs.delete(d);
    for (const f of [...files.keys()]) if (remapPath(f, path, "") !== null) files.delete(f);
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

  function saveImage(bytes: Uint8Array): string {
    if (bytes.length > MAX_IMAGE_BYTES) throw new StoreError("imageSize", "10MB보다 큰 그림");
    const ext = imageExt(bytes);
    if (!ext) throw new StoreError("imageType", "받지 않는 그림 종류");
    let path: string;
    do path = `${ATTACHMENTS_DIR}/${attachmentStem()}.${ext}`;
    while (images.has(path));
    images.set(path, bytes.slice());
    return `/${path}`;
  }

  return {
    folder() {
      return { dirs: new Set(dirs), files: new Map(files) };
    },
    useFolder(folder) {
      dirs = new Set(folder.dirs);
      files = new Map(folder.files);
    },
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
    async listTrash() {
      return childrenOf(TRASH_DIR, `${TRASH_DIR}/`);
    },
    async trash(path) {
      const kind = entry(path);
      await new Promise((r) => setTimeout(r, MOVE_DELAY_MS));
      dirs.add(TRASH_DIR);
      const name = trashFileName(baseName(path), kind === "folder", (n) => nameTaken(TRASH_DIR, n));
      relocate(path, `${TRASH_DIR}/${name}`);
      return name;
    },
    async restore(name, dir) {
      const from = trashItem(name);
      if (!isVisibleDir(dir)) throw new StoreError("invalid", `되살릴 수 없는 곳: ${dir}`);
      await new Promise((r) => setTimeout(r, MOVE_DELAY_MS));
      if (nameTaken(dir, name)) throw new StoreError("exists", `같은 이름: ${name}`);
      const to = joinPath(dir, name);
      relocate(from, to);
      return to;
    },
    async purge(name) {
      removeAll(trashItem(name));
    },
    async emptyTrash() {
      // 보이지 않는 파일까지 지우고 휴지통 폴더는 남긴다.
      for (const d of [...dirs]) if (d.startsWith(`${TRASH_DIR}/`)) dirs.delete(d);
      for (const f of [...files.keys()]) if (f.startsWith(`${TRASH_DIR}/`)) files.delete(f);
    },
    async saveImage(bytes) {
      return saveImage(bytes);
    },
    async readImage(path) {
      // Rust `attachments::read`와 같은 규칙: 숨김 조각은 맨 위 `.attachments`만, `..`·빈 조각은 안 된다.
      const parts = path.split("/");
      const ok = parts.every((p, i) => p !== "" && p !== "." && p !== ".." && (!isHidden(p) || (i === 0 && p === ATTACHMENTS_DIR && parts.length > 1)));
      const bytes = ok ? images.get(path) : undefined;
      const ext = bytes && bytes.length <= MAX_IMAGE_BYTES ? imageExt(bytes) : null;
      if (!bytes || !ext) throw new StoreError("invalid", `읽을 수 없는 그림: ${path}`);
      return new Blob([bytes], { type: imageMime(ext) });
    },
    async pickImage() {
      const file = await pickFile();
      if (!file) return null;
      // 한도를 넘는 파일은 통째로 읽기 전에 거른다(실제 앱의 고르기도 한도까지만 읽는다).
      if (file.size > MAX_IMAGE_BYTES) throw new StoreError("imageSize", "10MB보다 큰 그림");
      return saveImage(new Uint8Array(await file.arrayBuffer()));
    },
    async search(query) {
      // 실제 앱처럼 목록에 보이는 노트만, 저장된 내용으로 찾는다.
      return searchNotes(
        treeNotes(childrenOf("")).map((n) => ({ ...n, content: files.get(n.path) ?? null })),
        query,
      );
    },
  };
}

/** 브라우저의 파일 고르기(그림 종류만 보인다). 취소하면 null. */
function pickFile(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/png,image/jpeg,image/gif,image/webp";
    input.addEventListener("change", () => resolve(input.files?.[0] ?? null), { once: true });
    input.addEventListener("cancel", () => resolve(null), { once: true });
    input.click();
  });
}
