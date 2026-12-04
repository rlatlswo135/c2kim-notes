import { PrepareError, type Connection, type Poll } from "./types";

/** 가짜 GitHub가 승인(또는 실패)하기까지 걸리는 시간. */
const APPROVE_MS = 2000;
/** 가짜 저장소 준비에 걸리는 시간. */
const PREPARE_MS = 1000;

/**
 * 브라우저 모드(`pnpm dev`)의 가짜 연결. 기본은 안내를 끝낸 상태(시드 노트 화면)이고, `?fresh=1`이면 안내가 소개부터 뜬다.
 * 실패 주입: `auth=denied|expired|offline`(2초 뒤 그 실패), `repo=fail`(준비 실패), `repo=public`(공개 저장소가 이미 있음).
 * 브라우저 창·탭은 열지 않는다. 새로고침하면 처음으로 돌아간다.
 */
export function createFakeConnection(params: URLSearchParams): Connection {
  const auth = params.get("auth");
  const repo = params.get("repo");
  let attempt = 0;
  let startedAt = 0;

  return {
    async status() {
      return params.has("fresh") ? "onboarding" : "local";
    },
    async useLocal() {},
    async startLogin() {
      startedAt = Date.now();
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
    },
    async prepare() {
      await new Promise((r) => setTimeout(r, PREPARE_MS));
      if (repo === "fail") throw new PrepareError("other");
      if (repo === "public") throw new PrepareError("public");
    },
    async startNotes() {},
    async disconnect() {},
    onDisconnectRequested() {
      // 브라우저 모드에는 앱 메뉴가 없다.
      return () => {};
    },
    onSettingsRequested() {
      return () => {};
    },
  };
}
