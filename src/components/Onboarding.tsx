import { useEffect, useRef, useState, type ReactNode } from "react";
import { connection } from "../connect";
import { useGithubLogin } from "../connect/useGithubLogin";
import { GithubFlow, REPO_NAME } from "./GithubFlow";
import { OnboardingStage, type SceneName } from "./OnboardingStage";

type Page = "intro" | "github" | "custom" | "done";

const STEP_NAMES = ["소개", "GitHub 연동", "꾸미기", "완료"];

/** 장마다 무대의 장면. */
const SCENES: Record<Page, SceneName> = { intro: "note", github: "repo", custom: "themes", done: "ready" };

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
  /** 완료 장에 어떻게 왔는지: 연결했거나 `다음에`. */
  const [via, setVia] = useState<"github" | "local">("local");
  const [starting, setStarting] = useState(false);
  const titleRef = useRef<HTMLHeadingElement>(null);
  // 안내 중에는 쓰던 노트가 없어 합칠지 묻지 않고 바로 연결한다.
  const { link, copied, connect, cancel, finish, retry, copyCode } = useGithubLogin(async (attempt, _prepared, alive) => {
    await connection.connect(attempt, false);
    if (!alive()) return;
    finish();
    setVia("github");
    setPage("custom");
  });

  // 장이나 상태가 바뀌면 새 제목부터 읽히게 하고, Enter를 연달아 눌러도 다음 버튼이 실수로 눌리지 않게 한다.
  useEffect(() => {
    titleRef.current?.focus();
  }, [page, link.step]);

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
        {title("Mindleaf")}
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
        {link.step === "idle" ? (
          <>
            <p className="ob-lead">연결하면 노트가 내 GitHub 계정의 비공개 저장소에 보관됩니다. 나중에 해도 됩니다.</p>
            <div className="ob-actions">
              <button type="button" className="btn btn--primary" onClick={() => void connect()}>
                GitHub로 연결
              </button>
            </div>
          </>
        ) : (
          <GithubFlow
            link={link}
            copied={copied}
            onCopy={(code) => void copyCode(code)}
            onOpen={() => void connection.openLoginPage()}
            onCancel={cancel}
            onRetry={retry}
            codeOnStage
          />
        )}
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
      <h1 className="visually-hidden">Mindleaf 시작 안내</h1>
      <OnboardingStage
        at={at}
        scene={SCENES[page]}
        busy={page === "github" && link.step === "preparing"}
        still={page === "github" && link.step === "failed"}
        code={page === "github" && link.step === "code" ? link.code.userCode : undefined}
        onCopy={(code) => void copyCode(code)}
      />
      <main className="ob-main">
        {/* 장마다 새로 만들어 글이 차례로 들어온다. 같은 장 안에서 상태만 바뀌면 제목은 그대로 있고 새로 생긴 것만 들어온다 */}
        <div className="ob-body" key={page}>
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
