import { useCallback, useEffect, useState } from "react";
import App from "./App";
import { Onboarding } from "./components/Onboarding";
import { connection } from "./connect";
import { isBrowserMode } from "./store";

type Screen = "loading" | "onboarding" | "notes";

/**
 * 노트 폴더가 정해졌으면 노트 화면, 아니면 첫 실행 안내만 보인다. 안내 중에는 노트 화면이 없어
 * 목록 조회·단축키(⌘N 등)도 없다. 상태를 읽지 못하면 안내를 보인다.
 */
export function Root() {
  const [screen, setScreen] = useState<Screen>("loading");
  const showOnboarding = useCallback(() => setScreen("onboarding"), []);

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
  // 연결을 해제하면 안내가 소개부터 다시 뜬다.
  return <App onDisconnected={showOnboarding} />;
}
