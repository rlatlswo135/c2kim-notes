import { useCallback, useEffect, useRef, useState } from "react";
import { connection } from "./index";
import { PrepareError, type LoginCode, type PreparedRepo } from "./types";

/** `코드 복사`를 누른 뒤 `복사됨`으로 보이는 시간. */
const COPIED_MS = 2000;

/** GitHub 로그인의 진행. */
export type LoginStep =
  | { step: "idle" }
  /** 코드를 받는 중(짧다). */
  | { step: "requesting" }
  | { step: "code"; code: LoginCode }
  | { step: "preparing"; attempt: number }
  | { step: "failed"; reason: LoginFailure; attempt?: number };

/** `attempt`가 있으면(저장소 준비 실패) 다시 시도는 로그인을 다시 하지 않고 준비만 다시 한다. */
export type LoginFailure = "denied" | "expired" | "offline" | "repo" | "public";

/**
 * 준비가 끝났다. `alive()`는 그사이 취소·새 로그인·화면이 사라지지 않았는지다(아니면 결과를 버린다).
 * 던지면 준비 실패(`노트 저장소를 준비하지 못했습니다.`)로 보이고 `다시 시도`는 준비부터 다시 한다.
 */
export type OnPrepared = (attempt: number, prepared: PreparedRepo, alive: () => boolean) => Promise<void>;

/**
 * 첫 실행 안내와 설정 창이 함께 쓰는 GitHub 로그인: 코드 받기 → 간격마다 승인 묻기 → 저장소 준비. 취소하거나 새로 시작한 뒤,
 * 또는 화면이 사라진 뒤에 늦게 온 응답(승인 포함)은 차례 번호로 버린다. 준비 뒤의 일(연결·합치기)은 `onPrepared`가 한다.
 */
export function useGithubLogin(onPrepared: OnPrepared, onCancel?: () => void) {
  const [link, setLink] = useState<LoginStep>({ step: "idle" });
  const [copied, setCopied] = useState(false);
  /** 진행 차례. 연결을 시작·취소하거나 화면이 사라질 때마다 는다. 앞 차례의 늦은 응답은 버린다. */
  const turn = useRef(0);
  const copiedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** 복사 요청의 차례. 늦게 끝난 앞의 복사가 지금 표시를 바꾸지 않는다. */
  const copySeq = useRef(0);
  const onPreparedRef = useRef(onPrepared);
  onPreparedRef.current = onPrepared;
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  /** 화면이 사라지면 진행 중인 로그인을 그만둔다(늦은 승인으로 연결되지 않게). */
  useEffect(
    () => () => {
      const running = turn.current;
      turn.current++;
      clearTimeout(copiedTimer.current);
      if (running > 0) void connection.cancelLogin();
    },
    [],
  );

  /** 승인된 로그인으로 노트 저장소를 준비하고 `onPrepared`에 넘긴다. */
  const prepare = useCallback(async (mine: number, attempt: number) => {
    setLink({ step: "preparing", attempt });
    const alive = () => turn.current === mine;
    try {
      const prepared = await connection.prepare(attempt);
      if (!alive()) return;
      await onPreparedRef.current(attempt, prepared, alive);
    } catch (e) {
      if (!alive()) return;
      setLink({ step: "failed", reason: e instanceof PrepareError && e.kind === "public" ? "public" : "repo", attempt });
    }
  }, []);

  /** 간격마다 승인됐는지 묻는다. 너무 자주 물었다는 답이면 간격을 늘린다. */
  const wait = useCallback(
    (mine: number, code: LoginCode, intervalSec: number) => {
      setTimeout(async () => {
        if (turn.current !== mine) return;
        let poll;
        try {
          poll = await connection.poll(code.attempt);
        } catch {
          // 묻기 자체가 실패했다: 이 차례가 아직 지금이면 '연결하지 못함'으로 끝내고 다시 시도를 보인다.
          if (turn.current === mine) setLink({ step: "failed", reason: "offline" });
          return;
        }
        if (turn.current !== mine) return;
        switch (poll.kind) {
          case "pending":
            wait(mine, code, intervalSec);
            break;
          case "slowDown":
            wait(mine, code, poll.interval ?? intervalSec + 5);
            break;
          case "approved":
            void prepare(mine, code.attempt);
            break;
          case "denied":
          case "expired":
            setLink({ step: "failed", reason: poll.kind });
            break;
          case "failed":
            setLink({ step: "failed", reason: "offline" });
            break;
          case "stale":
            break;
        }
      }, intervalSec * 1000);
    },
    [prepare],
  );

  /**
   * `GitHub로 연결`·`다시 시도`(로그인 실패): 새 코드로 처음부터. `before`가 있으면 그것이 끝난 뒤에 코드를 받는다(그동안도 이 차례라
   * 취소·새 시작·화면이 사라지면 코드를 받지 않는다).
   */
  const connect = useCallback(async (before?: () => Promise<void>) => {
    const mine = ++turn.current;
    setCopied(false);
    setLink({ step: "requesting" });
    if (before) {
      await before();
      if (turn.current !== mine) return;
    }
    let code: LoginCode;
    try {
      code = await connection.startLogin();
    } catch {
      if (turn.current === mine) setLink({ step: "failed", reason: "offline" });
      return;
    }
    if (turn.current !== mine) return;
    setLink({ step: "code", code });
    wait(mine, code, code.interval);
  }, [wait]);

  /** `취소`: 처음 모습으로. 기다리기를 멈추고 받은 로그인 정보를 버린다. */
  const cancel = useCallback(() => {
    turn.current++;
    setLink({ step: "idle" });
    onCancelRef.current?.();
    void connection.cancelLogin();
  }, []);

  /** 연결이 끝났다: 처음 모습으로 돌아가고 앞 차례의 늦은 응답을 버린다(받은 로그인은 연결이 이미 가져갔다). */
  const finish = useCallback(() => {
    turn.current++;
    setLink({ step: "idle" });
  }, []);

  /** 준비 뒤의 일(연결)이 실패했다: 준비 실패로 보이고 `다시 시도`는 준비부터 다시 한다. */
  const fail = useCallback((reason: LoginFailure, attempt?: number) => {
    setLink({ step: "failed", reason, attempt });
  }, []);

  /** 지금 차례가 그대로인지 알려 주는 함수(그사이 취소·새 로그인·화면이 사라지면 false). */
  const alive = useCallback(() => {
    const mine = turn.current;
    return () => turn.current === mine;
  }, []);

  const retry = useCallback(() => {
    if (link.step === "failed" && link.attempt !== undefined) void prepare(++turn.current, link.attempt);
    else void connect();
  }, [link, prepare, connect]);

  /**
   * 클립보드에 넣었을 때만 `복사됨`을 보인다. 누르는 순간 앞의 `복사됨`은 지운다. 그사이 취소·새 코드·다음 복사가
   * 있었으면 이 결과는 버린다.
   */
  const copyCode = useCallback(async (code: string) => {
    const mine = ++copySeq.current;
    const atTurn = turn.current;
    clearTimeout(copiedTimer.current);
    setCopied(false);
    let ok = true;
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      ok = copyBySelection(code);
    }
    if (!ok || mine !== copySeq.current || atTurn !== turn.current) return;
    setCopied(true);
    clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setCopied(false), COPIED_MS);
  }, []);

  return { link, copied, connect, cancel, finish, fail, alive, retry, copyCode };
}

/** 클립보드 API를 쓸 수 없는 웹뷰에서는 보이지 않는 칸을 잠깐 만들어 선택해 복사한다. 실패해도 그 칸은 지운다. */
function copyBySelection(text: string): boolean {
  const field = document.createElement("textarea");
  field.value = text;
  document.body.appendChild(field);
  try {
    field.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
  }
}
