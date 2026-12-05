import type { RefObject } from "react";
import { isMac, shortcutLabel } from "../platform";
import { GearIcon, SidebarIcon, TocIcon } from "./Icons";

export type SaveStatus = "saving" | "saved" | "failed";

const SAVE_TEXT: Record<SaveStatus, string> = {
  saving: "저장 중…",
  saved: "저장됨",
  failed: "저장 안 됨",
};

interface Props {
  sideOpen: boolean;
  /** 목록이 오른쪽이면 접기 버튼이 오른쪽 끝(목록 바로 아래)으로 간다. */
  sidePosition: "left" | "right";
  onToggleSide: () => void;
  /** 열린 노트의 상대 경로. 없으면 경로와 저장 상태를 비운다. */
  notePath: string | null;
  noteName: string | null;
  saveStatus: SaveStatus | null;
  settingsOpen: boolean;
  onOpenSettings: () => void;
  settingsButtonRef: RefObject<HTMLButtonElement | null>;
  tocOpen: boolean;
  onToggleToc: () => void;
  /** 설정 창이 열려 있는 동안 닿지 않는다. */
  inert: boolean;
}

export function StatusBar(props: Props) {
  const { sideOpen, sidePosition, onToggleSide, notePath, noteName, saveStatus, settingsOpen, onOpenSettings, settingsButtonRef, tocOpen, onToggleToc, inert } =
    props;
  const label = sideOpen ? "노트 목록 접기" : "노트 목록 펴기";
  const dirs = notePath ? notePath.split("/").slice(0, -1) : [];
  const fullPath = noteName ? [...dirs, noteName].join(" / ") : "";
  const toggle = (
    <button
      type="button"
      className="btn btn--icon"
      aria-expanded={sideOpen}
      aria-label={label}
      title={`${label} ${shortcutLabel("\\")}`}
      onClick={onToggleSide}
    >
      <SidebarIcon side={sidePosition} />
    </button>
  );
  // 이름은 열려 있든 닫혀 있든 `목차`이고 상태는 aria-expanded로 알린다. 좁은 창에서는 CSS가 숨긴다.
  const toc = (
    <button
      type="button"
      className="btn btn--icon toc-toggle"
      aria-expanded={tocOpen}
      aria-label="목차"
      title={`목차 ${isMac ? "⌘⇧\\" : "Ctrl+Shift+\\"}`}
      onClick={onToggleToc}
    >
      <TocIcon />
    </button>
  );
  // 순서: 목록 왼쪽이면 접기 | 경로 … 저장 상태 | 설정 | 목차, 오른쪽이면 경로 … 저장 상태 | 목차 | 설정 | 접기.
  return (
    <footer className="statusbar" inert={inert}>
      {sidePosition === "left" && toggle}
      {noteName && (
        <span className="path" title={fullPath}>
          {dirs.length > 0 && <span className="path-dir">{dirs.join(" / ")} /</span>}
          <span className="path-name">{noteName}</span>
        </span>
      )}
      <span className={saveStatus === "failed" ? "status status--danger" : "status"} role="status">
        {noteName && saveStatus ? SAVE_TEXT[saveStatus] : ""}
      </span>
      {sidePosition === "right" && toc}
      <button
        type="button"
        ref={settingsButtonRef}
        className="btn btn--icon"
        aria-haspopup="dialog"
        aria-expanded={settingsOpen}
        aria-label="설정"
        title={`설정 ${shortcutLabel(",")}`}
        onClick={onOpenSettings}
      >
        <GearIcon />
      </button>
      {sidePosition === "left" && toc}
      {sidePosition === "right" && toggle}
    </footer>
  );
}
