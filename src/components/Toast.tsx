import { useEffect, useRef, useState } from "react";
import type { ToastKind } from "../session/useNoteSession";
import { AlertIcon, CloseIcon } from "./Icons";

const TEXT: Record<ToastKind, { title: string; detail?: string }> = {
  save: { title: "저장하지 못했습니다", detail: "내용은 화면에 그대로 있습니다. 다음 입력 때 다시 저장합니다." },
  open: { title: "노트를 열지 못했습니다" },
  create: { title: "노트를 만들지 못했습니다" },
  createFolder: { title: "폴더를 만들지 못했습니다" },
  rename: { title: "이름을 바꾸지 못했습니다" },
  move: { title: "옮기지 못했습니다" },
  moveExists: { title: "같은 이름이 이미 있어 옮기지 못했습니다" },
  delete: { title: "삭제하지 못했습니다" },
  restore: { title: "되살리지 못했습니다" },
  restoreExists: { title: "같은 이름이 이미 있어 되살리지 못했습니다" },
  purge: { title: "영구 삭제하지 못했습니다" },
  settingsRead: { title: "설정 파일을 읽지 못했습니다" },
  settingsSave: { title: "설정을 저장하지 못했습니다" },
  themeImport: { title: "테마 파일을 읽지 못했습니다" },
  openFile: { title: "파일을 열지 못했습니다" },
  logout: { title: "로그아웃하지 못했습니다" },
  connect: { title: "연결하지 못했습니다" },
  pushFailed: { title: "노트를 GitHub에 올리지 못했습니다", detail: "노트는 이 Mac에 있습니다." },
  imageType: { title: "이미지를 넣지 못했습니다", detail: "PNG, JPEG, GIF, WebP 파일만 넣을 수 있습니다." },
  imageSize: { title: "이미지를 넣지 못했습니다", detail: "10MB보다 큰 파일은 넣을 수 없습니다." },
  imageSave: { title: "이미지를 저장하지 못했습니다" },
};

/** 이만큼 지나면 사라진다. 마우스를 올리거나 포커스가 있으면 멈춘다. */
const VISIBLE_MS = 5000;

interface Props {
  kind: ToastKind;
  /** 같은 문구가 다시 오면 바뀌는 값. 시간을 다시 잰다. */
  id: number;
  onClose: () => void;
}

export function Toast({ kind, id, onClose }: Props) {
  const [hold, setHold] = useState({ hover: false, focus: false });
  const paused = hold.hover || hold.focus;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (paused) return;
    const timer = setTimeout(() => onCloseRef.current(), VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [id, paused]);

  const { title, detail } = TEXT[kind];
  return (
    <div
      className="toast"
      role="alert"
      onMouseEnter={() => setHold((h) => ({ ...h, hover: true }))}
      onMouseLeave={() => setHold((h) => ({ ...h, hover: false }))}
      onFocus={() => setHold((h) => ({ ...h, focus: true }))}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setHold((h) => ({ ...h, focus: false }));
      }}
    >
      <AlertIcon />
      <div className="toast-text">
        <strong>{title}</strong>
        {detail && <span>{detail}</span>}
      </div>
      <button type="button" className="toast-close" aria-label="알림 닫기" onClick={onClose}>
        <CloseIcon />
      </button>
    </div>
  );
}
