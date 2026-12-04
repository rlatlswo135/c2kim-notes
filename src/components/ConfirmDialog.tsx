import { useEffect, useRef } from "react";
import type { ConfirmRequest } from "../session/useNoteSession";

/** 창의 문구와 오른쪽 버튼. `danger`면 위험색(되돌릴 수 없는 것만, DESIGN.md). */
function text(request: ConfirmRequest): { title: string; detail: string; action: string; danger?: false } {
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
    case "deleteTheme":
      return { title: `'${request.name}' 테마를 삭제할까요?`, detail: "되돌릴 수 없습니다.", action: "삭제" };
    case "resetSettings":
      return { title: "설정을 기본값으로 다시 만들까요?", detail: "지금 settings.json의 내용이 지워집니다.", action: "다시 만들기" };
    case "disconnect":
      // 노트가 남고 다시 연결할 수 있어 위험색을 쓰지 않는다(design.md).
      return {
        title: "GitHub 연결을 해제할까요?",
        detail: "내려받은 노트는 이 Mac에 남습니다. 다시 연결하면 이어서 씁니다.",
        action: "연결 해제",
        danger: false,
      };
  }
}

interface Props {
  request: ConfirmRequest;
  /** true: 진행(내용을 버리거나, 영구 삭제하거나, 연결을 해제), false: 취소(Esc 포함). */
  onResult: (ok: boolean) => void;
}

/** 저장하지 못한 내용을 버릴지, 휴지통의 것을 영구 삭제할지, 연결을 해제할지 묻는 창. 처음 포커스는 `취소`. */
export function ConfirmDialog({ request, onResult }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    cancelRef.current?.focus();
    return () => dialog.close();
  }, []);

  const { title, detail, action, danger } = text(request);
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
        <button type="button" className={danger === false ? "btn" : "btn btn--danger"} onClick={() => onResult(true)}>
          {action}
        </button>
      </div>
    </dialog>
  );
}
