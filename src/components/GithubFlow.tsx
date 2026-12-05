import type { LoginFailure, LoginStep } from "../connect/useGithubLogin";
import { AlertIcon } from "./Icons";

/** 노트 저장소 이름(Rust `github::REPO_NAME`과 같다). */
export const REPO_NAME = "mindleaf-notes";

const FAILURE_TEXT: Record<LoginFailure, string> = {
  denied: "GitHub에서 연결을 거절했습니다.",
  expired: "코드가 만료됐습니다. 다시 시도하세요.",
  offline: "GitHub에 연결하지 못했습니다. 인터넷 연결을 확인하세요.",
  repo: "노트 저장소를 준비하지 못했습니다.",
  public: `공개 저장소 ${REPO_NAME}가 이미 있어 연결하지 못했습니다. GitHub에서 비공개로 바꾸거나 이름을 바꾼 뒤 다시 시도하세요.`,
};

interface Props {
  link: Exclude<LoginStep, { step: "idle" }>;
  copied: boolean;
  onCopy: (code: string) => void;
  onOpen: () => void;
  onCancel: () => void;
  onRetry: () => void;
  /** 코드를 다른 곳(첫 실행 안내의 무대)에 크게 보인다: 여기에는 화면 낭독기가 읽을 숨은 코드만 둔다. */
  codeOnStage?: boolean;
}

/** 로그인 진행 중의 모습(첫 실행 안내의 연동 장과 설정 창의 `GitHub` 묶음이 같이 쓴다): 코드 받는 중 · 코드 · 준비 중 · 실패. */
export function GithubFlow({ link, copied, onCopy, onOpen, onCancel, onRetry, codeOnStage = false }: Props) {
  switch (link.step) {
    case "requesting":
      return (
        <>
          <div className="ob-actions">
            <button type="button" className="btn btn--text" onClick={onCancel}>
              취소
            </button>
          </div>
          <WaitLine text="승인을 기다리는 중…" />
        </>
      );
    case "code":
      return (
        <>
          <p className="ob-lead">브라우저의 GitHub 페이지에 이 코드를 입력하고 승인하세요.</p>
          {codeOnStage ? (
            <p className="visually-hidden">코드 {link.code.userCode}</p>
          ) : (
            // 코드를 눌러도 복사된다(사용자 요청). 키보드로는 `코드 복사` 버튼을 쓴다
            <p className="ob-code" title="눌러서 복사" onClick={() => onCopy(link.code.userCode)}>
              <span className="visually-hidden">코드 </span>
              {link.code.userCode}
            </p>
          )}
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
          <WaitLine text="승인을 기다리는 중…" />
        </>
      );
    case "preparing":
      return <WaitLine text="노트 저장소를 준비하는 중…" />;
    case "failed":
      return <FailedLine text={FAILURE_TEXT[link.reason]} onRetry={onRetry} onCancel={onCancel} />;
  }
}

/** 기다리는 중: 움직이는 점과 문구. */
export function WaitLine({ text }: { text: string }) {
  return (
    <p className="ob-wait" role="status">
      {text}
    </p>
  );
}

/** 실패: 경고 아이콘과 문구, 그 아래 `다시 시도`·`취소`(다시 할 수 없으면 `취소`만). */
export function FailedLine({ text, onRetry, onCancel }: { text: string; onRetry?: () => void; onCancel: () => void }) {
  return (
    <>
      <p className="ob-alert" role="alert">
        <AlertIcon />
        <span>{text}</span>
      </p>
      <div className="ob-actions">
        {onRetry && (
          <button type="button" className="btn btn--primary" onClick={onRetry}>
            다시 시도
          </button>
        )}
        <button type="button" className="btn" onClick={onCancel}>
          취소
        </button>
      </div>
    </>
  );
}
