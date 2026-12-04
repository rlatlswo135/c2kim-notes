import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { FolderChange } from "../../Root";
import { connection, ConnectError, type ConnectionInfo } from "../../connect";
import { useGithubLogin } from "../../connect/useGithubLogin";
import type { ConfirmRequest, ToastKind } from "../../session/useNoteSession";
import { FailedLine, GithubFlow, REPO_NAME, WaitLine } from "../GithubFlow";
import { ConnectedIcon, NotConnectedIcon } from "../Icons";
import { MergeDialog, type MergeChoice } from "./MergeDialog";

/** 준비 뒤 합치기의 진행: 합칠지 묻는 중 · 합치는(연결하는) 중 · 합치기 실패. */
type Merge =
  | { kind: "ask"; attempt: number; count: number }
  | { kind: "merging"; merge: boolean }
  /** `retry`가 false면 합친 것을 되돌리지도 못했다: 남았을 수 있음을 알리고 `취소`만(취소 뒤 처음부터 다시 준비한다). */
  | { kind: "failed"; attempt: number; retry: boolean };

interface Props {
  ask: (request: ConfirmRequest) => Promise<boolean>;
  showToast: (kind: ToastKind) => void;
  /** 진행 중인 목록 작업(새 노트 만들기 등)이 끝날 때까지 기다린다. 저장소 준비가 노트를 세기 전에 부른다. */
  settleNotes: () => Promise<void>;
  /** 노트 폴더를 떠나기 전: 진행 중인 목록 작업을 기다리고 열린 노트 저장과 설정 쓰기를 마친다. 못 하면 알리고 false. */
  leaveFolder: () => Promise<boolean>;
  /** 떠나려다 폴더가 바뀌지 않았다(연결 실패): 설정을 다시 받는다. */
  stayInFolder: () => void;
  /** 노트 폴더가 바뀌었다: 노트 화면을 새 폴더로 다시 만든다. */
  onFolderChanged: (change: FolderChange) => void;
  /** 노트를 저장하고 연결하는 동안(창을 닫거나 다른 묶음으로 가지 못한다). 끝나면 그 일을 돌려준다(창 닫기가 기다린다). */
  onBusy: (work: Promise<unknown> | null) => void;
  /** 노트 폴더가 바뀐 뒤 새로 열렸다: 제목에 포커스를 둔다(눌렀던 버튼이 사라졌다). */
  focusTitle: boolean;
}

/**
 * 설정 창의 `GitHub` 묶음: 연결 상태(계정·저장소·노트 폴더)와 `로그아웃`, 연결되지 않았으면 `GitHub로 연결`.
 * 연결 흐름은 첫 실행 안내와 같다(`useGithubLogin`). 준비가 끝나면: 지금 노트 폴더가 그 저장소 폴더면 연결만 하고(화면 그대로),
 * 쓰던 노트가 없으면 합치지 않고, 저장소에 노트가 없으면 묻지 않고 합치며, 둘 다 있으면 묻는다. 폴더가 바뀌면 노트 화면이 새로 만들어진다.
 * 이 묶음이 사라지면(창을 닫거나 다른 묶음으로 감) 진행 중인 로그인은 취소된다. 합치기를 시작한 뒤에는 창이 닫히지 않는다.
 */
export function GithubPane({ ask, showToast, settleNotes, leaveFolder, stayInFolder, onFolderChanged, onBusy, focusTitle }: Props) {
  const [info, setInfo] = useState<ConnectionInfo | null>(null);
  const [merge, setMerge] = useState<Merge | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const flowRef = useRef<HTMLDivElement>(null);
  const connectRef = useRef<HTMLButtonElement>(null);
  const logoutRef = useRef<HTMLButtonElement>(null);
  /** 흐름이 끝나 `GitHub로 연결`이 다시 보이면 그리로 포커스를 돌려준다(취소, 로그아웃). */
  const focusConnect = useRef(false);

  const reloadInfo = useCallback(async () => {
    try {
      setInfo(await connection.info());
    } catch {
      // 읽지 못하면 앞의 모습 그대로 둔다.
    }
  }, []);

  useEffect(() => {
    void reloadInfo();
    if (focusTitle) titleRef.current?.focus();
    // 열 때 한 번.
  }, []);

  /**
   * 준비한 저장소로 연결한다. 폴더가 바뀌는 연결이면 먼저 노트와 설정을 저장하고(못 하면 연결하지 않고 처음 모습), 끝나면 노트 화면이 새로 만들어진다.
   * 실패하면 합치기면 `노트를 합치지 못했습니다.`(다시 시도는 합치기부터), 아니면 준비 실패로 보인다. 그동안 창을 닫거나 묶음을 옮기지 못한다.
   */
  const run = useCallback(
    (attempt: number, withMerge: boolean, alive: () => boolean) => {
      const work = (async () => {
        setMerge({ kind: "merging", merge: withMerge });
        if (!(await leaveFolder())) {
          cancelRef.current();
          return;
        }
        let result: { pushFailed: boolean };
        try {
          result = await connection.connect(attempt, withMerge);
        } catch (e) {
          stayInFolder();
          if (!alive()) return;
          const undone = !(e instanceof ConnectError && e.kind === "undo");
          if (withMerge || !undone) setMerge({ kind: "failed", attempt, retry: undone });
          else {
            setMerge(null);
            failRef.current("repo", attempt);
          }
          return;
        }
        onFolderChanged({ pushFailed: result.pushFailed });
      })();
      onBusy(work);
      void work.finally(() => onBusy(null));
    },
    [leaveFolder, stayInFolder, onFolderChanged, onBusy],
  );

  const login = useGithubLogin(
    async (attempt, prepared, alive) => {
      if (prepared.same) {
        // 같은 계정으로 다시 연결: 노트를 옮기거나 합치지 않고 연결만 한다. 화면은 그대로다.
        await connection.connect(attempt, false);
        if (!alive()) return;
        login.finish();
        await reloadInfo();
        titleRef.current?.focus();
      } else if (prepared.localNotes === 0) {
        run(attempt, false, alive);
      } else if (prepared.repoNotes === 0) {
        run(attempt, true, alive);
      } else {
        setMerge({ kind: "ask", attempt, count: prepared.localNotes });
      }
    },
    () => {
      setMerge(null);
      focusConnect.current = true;
    },
  );
  const cancelRef = useRef(login.cancel);
  cancelRef.current = login.cancel;
  const failRef = useRef(login.fail);
  failRef.current = login.fail;

  const alive = login.alive;
  function answerMerge(choice: MergeChoice) {
    if (merge?.kind !== "ask") return;
    if (choice === "cancel") login.cancel();
    else run(merge.attempt, choice === "merge", alive());
  }

  const flowing = login.link.step !== "idle" || merge !== null;
  const flowKey = `${login.link.step}/${merge?.kind ?? ""}`;
  // 흐름의 상태가 바뀌어 포커스가 있던 버튼이 사라지면 그 상태의 첫 버튼으로, 버튼이 없으면 제목으로 간다.
  useEffect(() => {
    if (!flowing || merge?.kind === "ask") return;
    const active = document.activeElement;
    if (active && active !== document.body && !hostRef.current?.contains(active)) return;
    (flowRef.current?.querySelector<HTMLElement>("button") ?? titleRef.current)?.focus();
  }, [flowKey]);
  useEffect(() => {
    if (flowing || !focusConnect.current || !connectRef.current) return;
    focusConnect.current = false;
    connectRef.current.focus();
  });

  async function logout() {
    if (!(await ask({ kind: "logout" }))) {
      // 취소하면 `로그아웃`으로 돌아간다.
      logoutRef.current?.focus();
      return;
    }
    try {
      await connection.logout();
    } catch {
      showToast("logout");
      return;
    }
    focusConnect.current = true;
    await reloadInfo();
  }

  function open(target: () => Promise<void>) {
    target().catch(() => showToast("openFile"));
  }

  const on = !flowing && info?.login != null;
  let body: ReactNode = null;
  if (flowing) {
    let flow: ReactNode;
    if (merge?.kind === "merging") flow = <WaitLine text={merge.merge ? "노트를 합치는 중…" : "노트 저장소를 준비하는 중…"} />;
    else if (merge?.kind === "failed")
      flow = (
        <FailedLine
          text={
            merge.retry
              ? "노트를 합치지 못했습니다."
              : "노트를 합치지 못했습니다. 저장소 폴더에 합치던 노트가 남아 있을 수 있습니다."
          }
          onRetry={merge.retry ? () => run(merge.attempt, true, alive()) : undefined}
          onCancel={login.cancel}
        />
      );
    else if (login.link.step !== "idle")
      flow = (
        <GithubFlow
          link={login.link}
          copied={login.copied}
          onCopy={(code) => void login.copyCode(code)}
          onOpen={() => void connection.openLoginPage()}
          onCancel={login.cancel}
          onRetry={login.retry}
        />
      );
    body = (
      <div className="gh-flow" ref={flowRef}>
        {flow}
      </div>
    );
  } else if (info?.login) {
    body = (
      <>
        <ul className="set-rows">
          <Fact name="계정" value={info.login} />
          <Fact
            name="저장소"
            value={`${info.login}/${REPO_NAME}`}
            action={
              <button type="button" className="link-btn" onClick={() => open(connection.openRepoPage)}>
                GitHub에서 보기
              </button>
            }
          />
          <Fact name="노트 폴더" value={info.folder} action={<FinderButton onClick={() => open(connection.openNotesFolder)} />} />
        </ul>
        <div className="set-actions">
          <button type="button" className="btn" ref={logoutRef} onClick={() => void logout()}>
            로그아웃
          </button>
        </div>
      </>
    );
  } else if (info) {
    body = (
      <>
        <p className="gh-note">노트는 이 Mac에만 보관됩니다.</p>
        <ul className="set-rows">
          <Fact name="노트 폴더" value={info.folder} action={<FinderButton onClick={() => open(connection.openNotesFolder)} />} />
        </ul>
        <div className="set-actions">
          <button type="button" className="btn btn--primary" ref={connectRef} onClick={() => void login.connect(settleNotes)}>
            GitHub로 연결
          </button>
        </div>
      </>
    );
  }

  return (
    <div className="gh" ref={hostRef}>
      <div className="set-h">
        <h2 tabIndex={-1} ref={titleRef}>
          GitHub
        </h2>
      </div>
      {info && (
        <p className="gh-status" role="status" data-on={on}>
          {on ? <ConnectedIcon /> : <NotConnectedIcon />}
          <span>{on ? "연결됨" : "연결되지 않음"}</span>
        </p>
      )}
      {body}
      {merge?.kind === "ask" && info && <MergeDialog count={merge.count} folder={info.folder} onResult={answerMerge} />}
    </div>
  );
}

/** 사실 줄: 이름 | 값 | 그 줄의 행동. */
function Fact({ name, value, action }: { name: string; value: string; action?: ReactNode }) {
  return (
    <li className="set-row set-row--fact">
      <span className="set-label">{name}</span>
      <span className="gh-val">{value}</span>
      {action ?? <span />}
    </li>
  );
}

function FinderButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="link-btn" onClick={onClick}>
      Finder에서 보기
    </button>
  );
}
