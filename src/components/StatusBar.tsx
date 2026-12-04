import type { RefObject } from "react";
import { shortcutLabel } from "../platform";
import { GearIcon, SidebarIcon } from "./Icons";

export type SaveStatus = "saving" | "saved" | "failed";

const SAVE_TEXT: Record<SaveStatus, string> = {
  saving: "저장 중…",
  saved: "저장됨",
  failed: "저장 안 됨",
};

interface Props {
  sideOpen: boolean;
  onToggleSide: () => void;
  /** 열린 노트의 상대 경로. 없으면 경로와 저장 상태를 비운다. */
  notePath: string | null;
  noteName: string | null;
  saveStatus: SaveStatus | null;
  settingsOpen: boolean;
  onOpenSettings: () => void;
  settingsButtonRef: RefObject<HTMLButtonElement | null>;
  /** 설정 창이 열려 있는 동안 닿지 않는다. */
  inert: boolean;
}

export function StatusBar(props: Props) {
  const { sideOpen, onToggleSide, notePath, noteName, saveStatus, settingsOpen, onOpenSettings, settingsButtonRef, inert } = props;
  const label = sideOpen ? "노트 목록 접기" : "노트 목록 펴기";
  const dirs = notePath ? notePath.split("/").slice(0, -1) : [];
  const fullPath = noteName ? [...dirs, noteName].join(" / ") : "";
  return (
    <footer className="statusbar" inert={inert}>
      <button
        type="button"
        className="btn btn--icon"
        aria-expanded={sideOpen}
        aria-label={label}
        title={`${label} ${shortcutLabel("\\")}`}
        onClick={onToggleSide}
      >
        <SidebarIcon />
      </button>
      {noteName && (
        <span className="path" title={fullPath}>
          {dirs.length > 0 && <span className="path-dir">{dirs.join(" / ")} /</span>}
          <span className="path-name">{noteName}</span>
        </span>
      )}
      <span className={saveStatus === "failed" ? "status status--danger" : "status"} role="status">
        {noteName && saveStatus ? SAVE_TEXT[saveStatus] : ""}
      </span>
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
    </footer>
  );
}
