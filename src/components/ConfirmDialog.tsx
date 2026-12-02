import { useEffect, useRef } from "react";
import type { ConfirmKind } from "../session/useNoteSession";

const TEXT: Record<ConfirmKind, { title: string; detail: string; action: string }> = {
  move: {
    title: "저장하지 못했습니다. 그래도 이동할까요?",
    detail: "이동하면 저장하지 못한 내용은 사라집니다.",
    action: "이동",
  },
  close: {
    title: "저장하지 못했습니다. 그래도 닫을까요?",
    detail: "닫으면 저장하지 못한 내용은 사라집니다.",
    action: "닫기",
  },
};

interface Props {
  kind: ConfirmKind;
  /** true: 내용을 버리고 진행, false: 취소(Esc 포함). */
  onResult: (ok: boolean) => void;
}

/** 저장하지 못한 내용을 버릴지 묻는 창. 처음 포커스는 `취소`. */
export function ConfirmDialog({ kind, onResult }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    cancelRef.current?.focus();
    return () => dialog.close();
  }, []);

  const { title, detail, action } = TEXT[kind];
  return (
    <dialog
      ref={dialogRef}
      className="dialog"
      role="alertdialog"
      aria-labelledby="confirm-title"
      aria-describedby="confirm-desc"
      onCancel={(e) => {
        e.preventDefault();
        onResult(false);
      }}
    >
      <h2 id="confirm-title">{title}</h2>
      <p id="confirm-desc">{detail}</p>
      <div className="dialog-actions">
        <button type="button" className="btn" ref={cancelRef} onClick={() => onResult(false)}>
          취소
        </button>
        <button type="button" className="btn btn--danger" onClick={() => onResult(true)}>
          {action}
        </button>
      </div>
    </dialog>
  );
}
