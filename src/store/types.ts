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

/** 목록 위 검색창의 결과. Rust `search::SearchResult`와 같은 모양이다. */
export interface SearchResult {
  /** 이름에 검색어가 든 노트. 이름이 검색어로 시작하는 것이 먼저, 그다음 이름 순(같으면 경로 순). */
  names: { name: string; path: string }[];
  /** 본문에 검색어가 든 노트(이름 순)와 일치한 줄(위에서 아래로, 노트마다 5줄까지). */
  bodies: BodyHit[];
  /** 어느 묶음이든 노트가 50개를 넘어 잘렸다. */
  truncated: boolean;
}

export interface BodyHit {
  name: string;
  path: string;
  /** `line`은 1부터 센 줄 번호다. 편집기가 받는 본문(BOM 없이, 줄 끝 LF)의 줄이다. */
  lines: { line: number; text: string }[];
  /** 보이지 않은 나머지 일치한 줄 수. */
  more: number;
}

/**
 * `exists`: 같은 이름이 이미 있다. `invalid`: 쓸 수 없는 이름·경로. `imageType`: 받지 않는 그림 종류. `imageSize`: 10MB보다 큰 그림.
 * 그 밖은 `other`. Rust `commands::CommandError`와 같다.
 */
export type StoreErrorKind = "exists" | "invalid" | "imageType" | "imageSize" | "other";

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
  /** 목록에 보이는 노트의 이름과 본문에서 검색어를 찾는다(규칙은 `search.ts`). 검색어가 비면 빈 결과. */
  search(query: string): Promise<SearchResult>;
  /**
   * 그림을 노트 폴더 맨 위의 `.attachments`에 새 이름으로 저장하고 노트에 적을 경로(`/.attachments/…`)를 돌려준다(규칙은 `images.ts`).
   * PNG·JPEG·GIF·WebP가 아니면 `imageType`, 10MB보다 크면 `imageSize`. 바이트는 받은 그대로 저장한다.
   */
  saveImage(bytes: Uint8Array): Promise<string>;
  /** 노트 폴더 기준 경로(앞의 `/` 없이)의 그림. 노트 폴더 밖·숨김 경로(맨 위 `.attachments` 안은 빼고)·그림이 아닌 것·10MB 초과는 실패. */
  readImage(path: string): Promise<Blob>;
  /** 파일 고르기 창으로 그림 하나를 골라 `saveImage`와 같은 검사로 넣고 그 경로를 돌려준다. 창을 취소하면 null. */
  pickImage(): Promise<string | null>;
}
