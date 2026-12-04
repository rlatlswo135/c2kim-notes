import { useEffect, useRef } from "react";
import type { ConfirmRequest } from "../session/useNoteSession";

function text(request: ConfirmRequest): { title: string; detail: string; action: string } {
  switch (request.kind) {
    case "move":
      return { title: "저장하지 못했습니다. 그래도 이동할까요?", detail: "이동하면 저장하지 못한 내용은 사라집니다.", action: "이동" };
    case "close":
      return { title: "저장하지 못했습니다. 그래도 닫을까요?", detail: "닫으면 저장하지 못한 내용은 사라집니다.", action: "닫기" };
    case "purge":
      return { title: `'${request.name}'을(를) 영구 삭제할까요?`, detail: "되돌릴 수 없습니다.", action: "영구 삭제" };
    case "empty":
      return {
        title: "휴지통을 비울까요?",
        detail: `항목 ${request.count}개가 영구 삭제됩니다. 되돌릴 수 없습니다.`,
        action: "비우기",
      };
  }
}

interface Props {
  request: ConfirmRequest;
  /** true: 진행(내용을 버리거나 영구 삭제), false: 취소(Esc 포함). */
  onResult: (ok: boolean) => void;
}

/** 저장하지 못한 내용을 버릴지, 휴지통의 것을 영구 삭제할지 묻는 창. 처음 포커스는 `취소`. */
export function ConfirmDialog({ request, onResult }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    cancelRef.current?.focus();
    return () => dialog.close();
  }, []);

  const { title, detail, action } = text(request);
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
