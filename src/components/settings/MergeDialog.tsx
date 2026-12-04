import { useEffect, useRef } from "react";

export type MergeChoice = "cancel" | "separate" | "merge";

interface Props {
  /** 이 Mac에서 쓰던 노트 수. */
  count: number;
  /** 쓰던 노트 폴더(`문서/C2Kim Notes/_local` 모양). */
  folder: string;
  onResult: (choice: MergeChoice) => void;
}

/**
 * 저장소에 이미 노트가 있을 때 합칠지 묻는 창: `취소`(왼쪽 끝)·`합치지 않고 연결`·`합쳐서 연결`. 처음 포커스는 `취소`, `Esc`는 `취소`와 같다.
 * 설정 창 안에서 뜨므로 키는 이 창에서 끝낸다(설정 창이 `Esc`·`Tab`을 다시 받지 않게).
 */
export function MergeDialog({ count, folder, onResult }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    cancelRef.current?.focus();
    return () => dialog.close();
  }, []);

  // `문서/…`는 '문서 폴더의 …'로 읽는다.
  const where = folder.startsWith("문서/") ? (
    <>
      문서 폴더의 <span className="path">{folder.slice("문서/".length)}</span>
    </>
  ) : (
    <span className="path">{folder}</span>
  );
  return (
    <dialog
      ref={dialogRef}
      className="dialog"
      role="alertdialog"
      aria-labelledby="merge-title"
      aria-describedby="merge-desc"
      onCancel={(e) => {
        e.preventDefault();
        onResult("cancel");
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          onResult("cancel");
        }
      }}
    >
      <h2 id="merge-title">저장소에 이미 노트가 있습니다</h2>
      <div id="merge-desc" className="dialog-desc">
        <p>
          이 Mac의 노트 {count}개를 저장소의 노트와 합칠까요? 같은 이름은 번호를 붙이고 어느 쪽도 덮어쓰지 않습니다.
        </p>
        <p>합치지 않으면 이 Mac의 노트는 {where}에 남고 앱에는 저장소의 노트가 보입니다.</p>
      </div>
      <div className="dialog-actions dialog-actions--split">
        <button type="button" className="btn" ref={cancelRef} onClick={() => onResult("cancel")}>
          취소
        </button>
        <button type="button" className="btn" onClick={() => onResult("separate")}>
          합치지 않고 연결
        </button>
        <button type="button" className="btn btn--primary" onClick={() => onResult("merge")}>
          합쳐서 연결
        </button>
      </div>
    </dialog>
  );
}
