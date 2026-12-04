import { useEffect, useState } from "react";
import App from "./App";
import { Onboarding } from "./components/Onboarding";
import { connection } from "./connect";
import { isBrowserMode } from "./store";

type Screen = "loading" | "onboarding" | "notes";

/** 노트 폴더가 바뀐 뒤 새 노트 화면이 이어서 보일 것. */
export interface FolderChange {
  /** 합친 노트를 GitHub에 올리지 못했다(연결은 됐다). */
  pushFailed: boolean;
}

/**
 * 노트 폴더가 정해졌으면 노트 화면, 아니면 첫 실행 안내만 보인다. 안내 중에는 노트 화면이 없어
 * 목록 조회·단축키(⌘N 등)도 없다. 상태를 읽지 못하면 안내를 보인다.
 * 노트 화면이 뜬 채 노트 폴더가 바뀌면(설정에서 연결) 노트 화면을 새로 만든다: 열린 노트·목록·휴지통·설정이 모두 새 폴더의 것이 되고,
 * 옛 폴더의 상태(저장 대기, 떠나는 중 표시)가 남지 않는다. 새 노트 화면은 설정 창의 `GitHub` 묶음을 연 채 시작한다.
 */
export function Root() {
  const [screen, setScreen] = useState<Screen>("loading");
  const [folder, setFolder] = useState<{ key: number; change?: FolderChange }>({ key: 0 });

  useEffect(() => {
    let alive = true;
    connection.status().then(
      (mode) => alive && setScreen(mode === "onboarding" ? "onboarding" : "notes"),
      () => alive && setScreen("onboarding"),
    );
    return () => {
      alive = false;
    };
  }, []);

  if (screen === "loading") return null;
  if (screen === "onboarding") return <Onboarding boxed={isBrowserMode} onStart={() => setScreen("notes")} />;
  return (
    <App
      key={folder.key}
      folderChange={folder.change}
      onFolderChanged={(change) => setFolder((f) => ({ key: f.key + 1, change }))}
    />
  );
}
