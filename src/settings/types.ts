/** JSON 객체. 설정·테마 파일은 사람이 손으로 고치므로 화면이 값을 하나씩 검사한다(`schema.ts`). */
export type JsonObject = Record<string, unknown>;

/**
 * 설정 파일의 한 자리 바꾸기. `path`는 객체 안으로 들어가는 이름들이다(`["overrides", "color.accent"]`).
 * 바꾸지 않은 자리(모르는 항목, 값이 이상한 항목)는 파일에 그대로 남는다. Rust `settings::Edit`와 같다.
 */
export type SettingsEdit = { op: "set"; path: string[]; value: unknown } | { op: "remove"; path: string[] };

/**
 * 내 테마 파일 하나. 이름은 파일 이름(확장자 제외)이다. 읽을 수 없는 파일은 `theme`이 null이다.
 * `file`은 실제 파일 이름이다: 대소문자를 가리는 볼륨에서는 같은 이름의 파일(`Bold.json`·`Bold.JSON`)이 여럿일 수 있다(`themeFileFor`).
 */
export interface ThemeFile {
  name: string;
  file: string;
  theme: JsonObject | null;
}

/** 노트 폴더의 `.mindleaf`(설정·테마 파일). 실제 앱은 Rust, 브라우저 모드는 메모리. */
export interface SettingsStore {
  /** 설정 파일. 없으면 null. 읽을 수 없으면(JSON 객체가 아님) 던진다. */
  read(): Promise<JsonObject | null>;
  /** 바뀐 자리만 고쳐 쓴다(처음이면 만든다). 읽을 수 없는 파일은 덮어쓰지 않고 던진다. */
  update(edits: SettingsEdit[]): Promise<void>;
  /** `기본값으로 다시 만들기`: 파일을 `settings`로 덮어쓴다. */
  reset(settings: JsonObject): Promise<void>;
  listThemes(): Promise<ThemeFile[]>;
  /** 같은 이름(기본 제공 테마의 이름 포함, 대소문자 무시)이면 `exists`, 쓸 수 없는 이름이면 `invalid`로 던진다. */
  saveTheme(name: string, theme: JsonObject): Promise<void>;
  /** 테마 파일 하나를 지운다(`file`: 목록의 실제 파일 이름). */
  deleteTheme(file: string): Promise<void>;
  /** 파일 고르기 창으로 테마를 가져와 그 이름을 돌려준다. 고르지 않았으면 null, 테마가 아니면 던진다. */
  importTheme(): Promise<string | null>;
  /** 기본 편집기로 연다. 없으면 `settings`로 만든 뒤 연다. */
  openSettingsFile(settings: JsonObject): Promise<void>;
  openThemesFolder(): Promise<void>;
  /** 앱 창이 다시 앞으로 왔다(그사이 밖에서 파일을 고쳤을 수 있다). 그만 들으려면 돌려준 함수를 부른다. */
  onWindowFocus(handler: () => void): () => void;
}
