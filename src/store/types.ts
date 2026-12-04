/** 보관 폴더 기준 상대 경로, `/` 구분. Rust `vault::TreeNode`와 같은 모양이다. */
export type TreeNode =
  | { kind: "folder"; name: string; path: string; children: TreeNode[] }
  | { kind: "note"; name: string; path: string };

/** 열 때 기억했다가 저장할 때 그대로 돌려주는 파일 형식. */
export interface FileFormat {
  crlf: boolean;
  bom: boolean;
}

export interface NoteFile {
  content: string;
  format: FileFormat;
}

/** `exists`: 같은 이름이 이미 있다. `invalid`: 쓸 수 없는 이름·경로. 그 밖은 `other`. Rust `commands::CommandError`와 같다. */
export type StoreErrorKind = "exists" | "invalid" | "other";

export class StoreError extends Error {
  constructor(
    readonly kind: StoreErrorKind,
    message: string,
  ) {
    super(message);
  }
}

/** 실패한 저장소 호출의 오류 종류. */
export function errorKind(e: unknown): StoreErrorKind {
  return e instanceof StoreError ? e.kind : "other";
}

/** 노트 파일을 읽고 쓰는 곳. 실제 앱은 Rust, 브라우저 모드는 메모리. */
export interface NoteStore {
  listTree(): Promise<TreeNode[]>;
  readNote(path: string): Promise<NoteFile>;
  writeNote(path: string, content: string, format: FileFormat): Promise<void>;
  /** `dir`(최상위는 "")에 빈 노트를 만들고 그 경로를 돌려준다. */
  createNote(dir: string): Promise<string>;
  /** `dir`에 `새 폴더`(이미 있으면 `새 폴더 2` …)를 만들고 그 경로를 돌려준다. */
  createFolder(dir: string): Promise<string>;
  /** 노트·폴더의 이름을 바꾸고 새 경로를 돌려준다. 노트는 `name`에 원래 확장자를 붙인다. */
  rename(path: string, name: string): Promise<string>;
  /** 노트·폴더를 `dir`로 옮기고 새 경로를 돌려준다. 같은 이름이 있으면 덮어쓰지 않고 `exists`. */
  move(path: string, dir: string): Promise<string>;
  /** 휴지통의 항목(목록과 같은 규칙). 경로는 휴지통(`.trash`) 기준이다. */
  listTrash(): Promise<TreeNode[]>;
  /** 노트·폴더를 휴지통 바로 아래로 보내고 휴지통 안의 이름을 돌려준다. 같은 이름이 있으면 번호를 붙인다. */
  trash(path: string): Promise<string>;
  /** 휴지통 맨 위 단계의 항목(`name`)을 `dir`로 되살리고 새 경로를 돌려준다. 같은 이름이 있으면 덮어쓰지 않고 `exists`. */
  restore(name: string, dir: string): Promise<string>;
  /** 휴지통 맨 위 단계의 항목 하나를 영구 삭제한다. */
  purge(name: string): Promise<void>;
  /** 휴지통 안을 모두(보이지 않는 파일까지) 영구 삭제한다. */
  emptyTrash(): Promise<void>;
}
