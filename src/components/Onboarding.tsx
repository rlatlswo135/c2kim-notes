import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { connection, PrepareError, type LoginCode } from "../connect";
import { AlertIcon } from "./Icons";

/** 노트 저장소 이름(Rust `github::REPO_NAME`과 같다). */
const REPO_NAME = "vaults-test";
/** `코드 복사`를 누른 뒤 `복사됨`으로 보이는 시간. */
const COPIED_MS = 2000;

type Page = "intro" | "github" | "custom" | "done";

/** GitHub 연동 장의 진행. */
type Link =
  | { step: "idle" }
  /** 코드를 받는 중(짧다). */
  | { step: "requesting" }
  | { step: "code"; code: LoginCode }
  | { step: "preparing"; attempt: number }
  | { step: "failed"; reason: Failure; attempt?: number };

/** `attempt`가 있으면(저장소 준비 실패) 다시 시도는 로그인을 다시 하지 않고 준비만 다시 한다. */
type Failure = "denied" | "expired" | "offline" | "repo" | "public";

const FAILURE_TEXT: Record<Failure, string> = {
  denied: "GitHub에서 연결을 거절했습니다.",
  expired: "코드가 만료됐습니다. 다시 시도하세요.",
  offline: "GitHub에 연결하지 못했습니다. 인터넷 연결을 확인하세요.",
  repo: "노트 저장소를 준비하지 못했습니다.",
  public: `공개 저장소 ${REPO_NAME}가 이미 있어 연결하지 못했습니다. GitHub에서 비공개로 바꾸거나 이름을 바꾼 뒤 다시 시도하세요.`,
};

const STEP_NAMES = ["소개", "GitHub 연동", "꾸미기", "완료"];

interface Props {
  /** `.ob-desk`(브라우저 모드: 빈 바탕 가운데의 720x520 상자) 안에 그린다. 실제 앱은 창 전체가 안내다. */
  boxed: boolean;
  /** `시작하기`를 눌러 노트 폴더가 정해지고 창이 노트 창으로 커졌다. */
  onStart: () => void;
}

/**
 * 첫 실행 안내: 소개 → GitHub 연동 → 꾸미기 → 완료를 한 장씩 넘긴다(design.md). 꾸미기는 읽고 넘기는 장이다(안내 중에는 설정을 저장할 노트 폴더가 없다). 장이나 상태가 바뀌면 제목에 포커스를 둔다.
 * 연동 장에서 로그인·준비가 진행되는 동안에는 `뒤로`·`다음에`가 없고 `취소`로 그만둔다. 취소하거나 새로 시작한 뒤에
 * 늦게 온 응답(승인 포함)은 차례 번호로 버린다.
 */
export function Onboarding({ boxed, onStart }: Props) {
  const [page, setPage] = useState<Page>("intro");
  const [link, setLink] = useState<Link>({ step: "idle" });
  /** 완료 장에 어떻게 왔는지: 연결했거나 `다음에`. */
  const [via, setVia] = useState<"github" | "local">("local");
  const [copied, setCopied] = useState(false);
  const [starting, setStarting] = useState(false);
  /** 진행 차례. 연결을 시작·취소하거나 안내가 사라질 때마다 는다. 앞 차례의 늦은 응답은 버린다. */
  const turn = useRef(0);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** 복사 요청의 차례. 늦게 끝난 앞의 복사가 지금 표시를 바꾸지 않는다. */
  const copySeq = useRef(0);

  useEffect(
    () => () => {
      turn.current++;
      clearTimeout(copiedTimer.current);
    },
    [],
  );

  // 장이나 상태가 바뀌면 새 제목부터 읽히게 하고, Enter를 연달아 눌러도 다음 버튼이 실수로 눌리지 않게 한다.
  useEffect(() => {
    titleRef.current?.focus();
  }, [page, link.step]);

  /** 승인된 로그인으로 노트 저장소를 준비하고 연결한다. 안내 중에는 쓰던 노트가 없어 합칠지 묻지 않는다. */
  const prepare = useCallback(async (mine: number, attempt: number) => {
    setLink({ step: "preparing", attempt });
    try {
      await connection.prepare(attempt);
      if (turn.current !== mine) return;
      await connection.connect(attempt, false);
    } catch (e) {
      if (turn.current !== mine) return;
      setLink({ step: "failed", reason: e instanceof PrepareError && e.kind === "public" ? "public" : "repo", attempt });
      return;
    }
    if (turn.current !== mine) return;
    setVia("github");
    setPage("custom");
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

  /** `GitHub로 연결`·`다시 시도`(로그인 실패): 새 코드로 처음부터. */
  const connect = useCallback(async () => {
    const mine = ++turn.current;
    setCopied(false);
    setLink({ step: "requesting" });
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

  /** `취소`: 연동 장의 처음 모습으로. 기다리기를 멈추고 받은 로그인 정보를 버린다. */
  const cancel = useCallback(() => {
    turn.current++;
    setLink({ step: "idle" });
    void connection.cancelLogin();
  }, []);

  function retry() {
    if (link.step === "failed" && link.attempt !== undefined) void prepare(++turn.current, link.attempt);
    else void connect();
  }

  /**
   * 클립보드에 넣었을 때만 `복사됨`을 보인다. 누르는 순간 앞의 `복사됨`은 지운다. 그사이 취소·새 코드·다음 복사가
   * 있었으면 이 결과는 버린다.
   */
  async function copyCode(code: string) {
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
  }

  /** `시작하기`: `다음에`로 왔으면 로컬 노트 폴더를 정한 뒤 창을 노트 창으로 키운다. */
  async function start() {
    if (starting) return;
    setStarting(true);
    try {
      if (via === "local") await connection.useLocal();
      await connection.startNotes();
    } catch {
      setStarting(false);
      return;
    }
    onStart();
  }

  const at = { intro: 0, github: 1, custom: 2, done: 3 }[page];
  const busy = page === "github" && link.step !== "idle";
  let body: ReactNode;
  let back: (() => void) | null = null;
  let next: ReactNode = null;

  const title = (text: string) => (
    <h2 className="ob-title" tabIndex={-1} ref={titleRef}>
      {text}
    </h2>
  );

  if (page === "intro") {
    body = (
      <>
        {title("C2Kim Notes")}
        <p className="ob-lead">마크다운으로 쓰고 폴더로 정리하는 노트입니다.</p>
      </>
    );
    next = (
      <button type="button" className="btn btn--primary" onClick={() => setPage("github")}>
        다음
      </button>
    );
  } else if (page === "github") {
    body = (
      <>
        {title("GitHub에 보관하기")}
        <GithubStep
          link={link}
          copied={copied}
          onConnect={() => void connect()}
          onCopy={(code) => void copyCode(code)}
          onOpen={() => void connection.openLoginPage()}
          onCancel={cancel}
          onRetry={retry}
        />
      </>
    );
    if (!busy) {
      back = () => setPage("intro");
      next = (
        <button
          type="button"
          className="btn"
          onClick={() => {
            setVia("local");
            setPage("custom");
          }}
        >
          다음에
        </button>
      );
    }
  } else if (page === "custom") {
    body = (
      <>
        {title("내 손에 맞게")}
        <p className="ob-lead">색·글꼴·글자 크기를 설정에서 바꿀 수 있습니다. 테마로 저장해 나눌 수도 있습니다.</p>
      </>
    );
    // 연결을 끝냈으면 GitHub 연동 장으로 되돌아가지 않는다(되돌리는 길은 설정의 `로그아웃`).
    if (via === "local") back = () => setPage("github");
    next = (
      <button type="button" className="btn btn--primary" onClick={() => setPage("done")}>
        다음
      </button>
    );
  } else {
    body = (
      <>
        {title("준비됐습니다")}
        <p className="ob-lead">
          {via === "github"
            ? `노트는 GitHub의 비공개 저장소 ${REPO_NAME}에 보관됩니다.`
            : "노트는 이 Mac에만 보관됩니다. 설정에서 언제든 GitHub에 연결할 수 있습니다."}
        </p>
      </>
    );
    back = () => setPage("custom");
    next = (
      <button type="button" className="btn btn--primary" onClick={() => void start()}>
        시작하기
      </button>
    );
  }

  const sheet = (
    <div className="ob">
      <h1 className="visually-hidden">C2Kim Notes 시작 안내</h1>
      <main className="ob-main">
        <div className="ob-body">
          {/* 그림이 들어갈 자리. 이번에는 비어 있다 */}
          <div className="ob-art" aria-hidden="true" />
          {body}
        </div>
      </main>
      <footer className="ob-foot">
        {back ? (
          <button type="button" className="btn btn--text" onClick={back}>
            뒤로
          </button>
        ) : (
          <span />
        )}
        <ol className="ob-steps" aria-label={`${STEP_NAMES.length}단계 중 ${at + 1}단계, ${STEP_NAMES[at]}`}>
          {STEP_NAMES.map((name, i) => (
            <li key={name} aria-current={i === at ? "step" : undefined} />
          ))}
        </ol>
        {next ?? <span />}
      </footer>
    </div>
  );
  return boxed ? <div className="ob-desk">{sheet}</div> : sheet;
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

interface GithubStepProps {
  link: Link;
  copied: boolean;
  onConnect: () => void;
  onCopy: (code: string) => void;
  onOpen: () => void;
  onCancel: () => void;
  onRetry: () => void;
}

/** GitHub 연동 장의 제목 아래: 처음 · 코드 · 준비 중 · 실패. */
function GithubStep({ link, copied, onConnect, onCopy, onOpen, onCancel, onRetry }: GithubStepProps) {
  switch (link.step) {
    case "idle":
      return (
        <>
          <p className="ob-lead">연결하면 노트가 내 GitHub 계정의 비공개 저장소에 보관됩니다. 나중에 해도 됩니다.</p>
          <div className="ob-actions">
            <button type="button" className="btn btn--primary" onClick={onConnect}>
              GitHub로 연결
            </button>
          </div>
        </>
      );
    case "requesting":
      return (
        <>
          <div className="ob-actions">
            <button type="button" className="btn btn--text" onClick={onCancel}>
              취소
            </button>
          </div>
          <p className="ob-wait" role="status">
            승인을 기다리는 중…
          </p>
        </>
      );
    case "code":
      return (
        <>
          <p className="ob-lead">브라우저의 GitHub 페이지에 이 코드를 입력하고 승인하세요.</p>
          {/* 코드를 눌러도 복사된다(사용자 요청). 키보드로는 `코드 복사` 버튼을 쓴다 */}
          <p className="ob-code" title="눌러서 복사" onClick={() => onCopy(link.code.userCode)}>
            <span className="visually-hidden">코드 </span>
            {link.code.userCode}
          </p>
          <div className="ob-actions">
            <button type="button" className="btn btn--primary ob-copy" onClick={() => onCopy(link.code.userCode)}>
              {copied ? "복사됨" : "코드 복사"}
            </button>
            <button type="button" className="btn" onClick={onOpen}>
              GitHub 열기
            </button>
            <button type="button" className="btn btn--text" onClick={onCancel}>
              취소
            </button>
          </div>
          <p className="ob-wait" role="status">
            승인을 기다리는 중…
          </p>
        </>
      );
    case "preparing":
      return (
        <p className="ob-wait" role="status">
          노트 저장소를 준비하는 중…
        </p>
      );
    case "failed":
      return (
        <>
          <p className="ob-alert" role="alert">
            <AlertIcon />
            <span>{FAILURE_TEXT[link.reason]}</span>
          </p>
          <div className="ob-actions">
            <button type="button" className="btn btn--primary" onClick={onRetry}>
              다시 시도
            </button>
            <button type="button" className="btn" onClick={onCancel}>
              취소
            </button>
          </div>
        </>
      );
  }
}
