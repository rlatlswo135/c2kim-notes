import { memoryStore, type MemoryFolder } from "../store";
import { baseName, isHidden, isSameName, joinPath, noteStem, parentDir } from "../store/rules";
import { SEED_FILES } from "../store/seed";
import { ConnectError, PrepareError, type Connection, type Poll, type PreparedRepo } from "./types";

/** 가짜 GitHub가 승인(또는 실패)하기까지 걸리는 시간. */
const APPROVE_MS = 2000;
/** 가짜 저장소 준비에 걸리는 시간. */
const PREPARE_MS = 1000;
/** 가짜 합치기에 걸리는 시간. */
const MERGE_MS = 300;
const ACCOUNT = "mindleaf-test";
const LOCAL_FOLDER = "문서/Mindleaf/_local";
const REPO_FOLDER = `문서/Mindleaf/${ACCOUNT}/mindleaf-notes`;
const WELCOME = "시작하기.md";
const WELCOME_TEXT = SEED_FILES[WELCOME];

/** `remote=notes`: 저장소에 이미 있는 노트. `일상/장보기`는 시드와 내용이 다르고 `시작하기`는 처음 그대로다. */
const REMOTE_NOTES: Record<string, string> = {
  [WELCOME]: WELCOME_TEXT,
  "회의록.md": "# 회의록\n\n- 다음 주 일정 정하기\n",
  "일상/장보기.md": "- 두부\n- 대파\n",
};

/**
 * 브라우저 모드(`pnpm dev`)의 가짜 연결. 기본은 안내를 끝낸 로컬 상태(연결되지 않음, 시드 노트 화면)이고,
 * `?fresh=1`이면 안내가 소개부터, `?conn=github`이면 계정 `mindleaf-test`로 연결된 상태로 뜬다.
 * 실패 주입: `auth=denied|expired|offline`(2초 뒤 그 실패), `repo=fail`(준비 실패), `repo=public`(공개 저장소가 이미 있음),
 * `merge=fail`(합치기 실패). `remote=notes`면 저장소에 노트가 이미 있다.
 * 연결하면 메모리 저장소의 노트 폴더를 저장소 폴더로 바꾼다(합치면 쓰던 노트 + 저장소 노트). 합치기 규칙은 완료 조건을 낼 만큼만
 * 흉내 낸다(정답은 Rust `merge`). 브라우저 창·탭·Finder는 열지 않는다. 새로고침하면 처음으로 돌아간다.
 */
export function createFakeConnection(params: URLSearchParams): Connection {
  const auth = params.get("auth");
  const repo = params.get("repo");
  const failMerge = params.get("merge") === "fail";
  let login: string | null = params.get("conn") === "github" ? ACCOUNT : null;
  let folder = login ? REPO_FOLDER : LOCAL_FOLDER;
  /** 저장소 폴더의 내용. 연결된 채로 시작하면 지금 노트 폴더가 그것이다. */
  let repoFolder: MemoryFolder | null = null;
  let attempt = 0;
  let startedAt = 0;
  let prepared: number | null = null;

  function remoteFolder(): MemoryFolder {
    const files = new Map(Object.entries(params.get("remote") === "notes" ? REMOTE_NOTES : { [WELCOME]: WELCOME_TEXT }));
    const dirs = new Set([...files.keys()].map(parentDir).filter((d) => d !== ""));
    return { dirs, files };
  }

  return {
    async status() {
      if (params.has("fresh")) return "onboarding";
      return login ? "github" : "local";
    },
    async info() {
      return { login, folder };
    },
    async useLocal() {},
    async startLogin() {
      startedAt = Date.now();
      prepared = null;
      return { attempt: ++attempt, userCode: "WDJB-MJHT", interval: APPROVE_MS / 1000, expiresIn: 900 };
    },
    async openLoginPage() {},
    async poll(asked): Promise<Poll> {
      if (asked !== attempt) return { kind: "stale" };
      // 화면은 간격(2초)마다 묻는다. 타이머가 조금 일찍 와도 첫 물음에서 답하도록 여유를 둔다.
      if (Date.now() - startedAt < APPROVE_MS - 200) return { kind: "pending" };
      if (auth === "denied") return { kind: "denied" };
      if (auth === "expired") return { kind: "expired" };
      if (auth === "offline") return { kind: "failed" };
      return { kind: "approved" };
    },
    async cancelLogin() {
      attempt++;
      prepared = null;
    },
    async prepare(asked): Promise<PreparedRepo> {
      await new Promise((r) => setTimeout(r, PREPARE_MS));
      if (repo === "fail") throw new PrepareError("other");
      if (repo === "public") throw new PrepareError("public");
      if (asked !== attempt) throw new PrepareError("other");
      repoFolder ??= remoteFolder();
      prepared = asked;
      const same = folder === REPO_FOLDER;
      return {
        same,
        localNotes: same || !memoryStore ? 0 : countNotes(memoryStore.folder()),
        repoNotes: countNotes(repoFolder),
      };
    },
    async connect(asked, merge) {
      if (asked !== attempt || prepared !== asked || !repoFolder) throw new ConnectError("other");
      if (folder !== REPO_FOLDER && memoryStore) {
        await new Promise((r) => setTimeout(r, MERGE_MS));
        if (merge && failMerge) throw new ConnectError("other");
        const local = memoryStore.folder();
        const next = merge && countNotes(local) > 0 ? mergeInto(local, repoFolder) : repoFolder;
        memoryStore.useFolder(next);
      }
      login = ACCOUNT;
      folder = REPO_FOLDER;
      attempt++;
      prepared = null;
      return { pushFailed: false };
    },
    async logout() {
      login = null;
    },
    async openRepoPage() {},
    async openNotesFolder() {},
    async startNotes() {},
    onSettingsRequested() {
      // 브라우저 모드에는 앱 메뉴가 없다.
      return () => {};
    },
  };
}

function visible(path: string): boolean {
  return !path.split("/").some(isHidden);
}

function isPristineWelcome(path: string, content: string): boolean {
  return path === WELCOME && content === WELCOME_TEXT;
}

/** 보이는 노트 수(처음 그대로의 `시작하기`는 세지 않는다). */
function countNotes({ files }: MemoryFolder): number {
  let n = 0;
  for (const [path, content] of files) {
    if (visible(path) && noteStem(baseName(path)) !== null && !isPristineWelcome(path, content)) n++;
  }
  return n;
}

/** 쓰던 노트를 저장소 폴더에 복사한 결과: 같은 이름·같은 내용은 하나, 다른 내용은 가져오는 쪽에 번호. 숨김 항목은 가져오지 않는다. */
function mergeInto(local: MemoryFolder, repo: MemoryFolder): MemoryFolder {
  const dirs = new Set(repo.dirs);
  const files = new Map(repo.files);
  const taken = (dir: string, name: string) =>
    [...dirs, ...files.keys()].some((p) => parentDir(p) === dir && isSameName(baseName(p), name));
  for (const dir of local.dirs) if (visible(dir)) dirs.add(dir);
  for (const [path, content] of local.files) {
    if (!visible(path) || isPristineWelcome(path, content)) continue;
    const dir = parentDir(path);
    const name = baseName(path);
    if (!taken(dir, name)) {
      files.set(path, content);
      continue;
    }
    if (files.get(path) === content) continue;
    const dot = name.lastIndexOf(".");
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    let n = 2;
    while (taken(dir, `${stem} ${n}${ext}`)) n++;
    files.set(joinPath(dir, `${stem} ${n}${ext}`), content);
  }
  return { dirs, files };
}
