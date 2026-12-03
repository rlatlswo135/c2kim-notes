import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { isInvalidName } from "../store/rules";

/** 이름 바꾸기 요청의 결과. `exists`면 입력 칸을 그대로 두고 문구를 보인다. `busy`면 다른 처리 중이라 무시됐다. */
export type RenameResult = "done" | "exists" | "busy";

export type RenameError = "invalid" | "exists";

export const RENAME_ERROR_TEXT: Record<RenameError, string> = {
  invalid: "이름에 쓸 수 없는 글자가 있습니다",
  exists: "같은 이름이 이미 있습니다",
};

interface Props {
  /** 지금 이름(노트는 확장자 없이). */
  name: string;
  errorId: string;
  error: RenameError | null;
  onError: (error: RenameError | null) => void;
  /** 바꿀 이름(앞뒤 공백을 뗀 것)으로 바꾸기를 요청한다. */
  onSubmit: (name: string) => Promise<RenameResult>;
  onCancel: () => void;
}

/**
 * 목록 줄 안의 이름 입력 칸. Enter·칸 밖 클릭으로 확정하고 Esc로 취소한다.
 * 칸 안의 키와 클릭은 글자 입력에만 쓰이고 줄의 동작(열기·펼치기·줄 이동)으로 번지지 않는다.
 */
export function RenameField({ name, errorId, error, onError, onSubmit, onCancel }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(name);
  /** 확정 요청을 기다리는 중. 그동안의 Enter·칸 밖 클릭은 무시한다. */
  const pending = useRef(false);
  /** 칸이 닫혔다(확정·취소). 닫히며 생기는 blur는 무시한다. */
  const closed = useRef(false);
  /**
   * 칸 밖을 누르는 중이다(누른 순간부터 뗀 직후까지). 이 사이의 blur만 '칸 밖 클릭'으로 보고, Tab 같은 포커스 이동과 가른다.
   * 포커스를 옮기지 않는 곳(너비 손잡이 등)을 눌러 blur가 없었으면 표시는 뗀 뒤 사라진다.
   */
  const pointerOutside = useRef(false);

  useEffect(() => {
    const input = inputRef.current!;
    input.focus();
    input.select();
    const onPointerDown = (e: PointerEvent) => {
      pointerOutside.current = e.target !== input;
    };
    const onPointerUp = () => setTimeout(() => (pointerOutside.current = false));
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointerup", onPointerUp, true);
    document.addEventListener("pointercancel", onPointerUp, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerup", onPointerUp, true);
      document.removeEventListener("pointercancel", onPointerUp, true);
    };
  }, []);

  async function submit(fromBlur: boolean) {
    if (pending.current || closed.current) return;
    const next = value.trim();
    // 비었거나 원래 이름과 같으면 아무것도 바꾸지 않고 끝낸다.
    if (next === "" || next === name) return close(onCancel);
    if (isInvalidName(next)) {
      // 칸 밖을 누른 것은 다른 곳으로 옮겨 간 것이므로 문구를 띄우지 않고 취소한다.
      return fromBlur ? close(onCancel) : onError("invalid");
    }
    pending.current = true;
    const result = await onSubmit(next);
    pending.current = false;
    if (result === "exists") {
      if (fromBlur) return close(onCancel);
      onError("exists");
      inputRef.current?.focus();
    } else if (result === "done") {
      closed.current = true;
    }
  }

  function close(action: () => void) {
    closed.current = true;
    action();
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    e.stopPropagation();
    // 한글 조합 중의 Enter·Esc는 조합을 끝내는 데 쓴다.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") {
      e.preventDefault();
      void submit(false);
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (!pending.current) close(onCancel);
    }
  }

  return (
    <input
      ref={inputRef}
      className="rename"
      value={value}
      aria-label={`${name} 이름 바꾸기`}
      aria-invalid={error !== null}
      aria-describedby={error ? errorId : undefined}
      spellCheck={false}
      autoComplete="off"
      onChange={(e) => {
        setValue(e.target.value);
        if (error) onError(null);
      }}
      onKeyDown={onKeyDown}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onBlur={() => {
        // 다른 앱으로 옮겨 간 것(창이 포커스를 잃음)은 칸 밖 클릭이 아니다.
        if (!document.hasFocus()) return;
        // 확정 요청을 기다리는 중이면 그 결과가 칸을 닫는다(취소처럼 보이게 먼저 닫지 않는다).
        if (pending.current) return;
        const clickedOutside = pointerOutside.current;
        pointerOutside.current = false;
        // 칸 밖 클릭만 확정한다. Tab 같은 포커스 이동이나, 오류 문구가 보이는 채로 칸 밖을 누른 것은 취소로 본다.
        if (clickedOutside && !error) void submit(true);
        else close(onCancel);
      }}
    />
  );
}
