import type { KeyboardEvent, RefObject } from "react";
import { ChevronDownIcon, ChevronUpIcon, CloseIcon } from "./Icons";

interface Props {
  value: string;
  onChange: (value: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
  /** 일치 수: 지금 것의 차례(1부터)와 전체. 전체가 0이면 `결과 없음`. */
  count: { current: number; total: number };
  onStep: (dir: 1 | -1) => void;
  onClose: () => void;
}

/**
 * 편집 영역 맨 위의 찾기 막대: 입력 칸 · 일치 수 · `이전` · `다음` … `닫기`. 이것뿐이다(바꾸기·선택지 없음).
 * Enter는 다음, ⇧Enter는 이전, Esc는 닫기.
 */
export function FindBar({ value, onChange, inputRef, count, onStep, onClose }: Props) {
  const empty = value.trim() === "";
  const none = empty || count.total === 0;

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    // 한글 조합 중의 Enter·Esc는 조합을 끝내는 키다.
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      onStep(e.shiftKey ? -1 : 1);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  }

  return (
    <div className="findbar" role="search" aria-label="노트 안에서 찾기">
      <div className="findbar-in">
        <input
          ref={inputRef}
          className="find-input"
          type="text"
          placeholder="찾기"
          aria-label="찾을 말"
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <span className="find-count" role="status">
          {empty ? "" : count.total === 0 ? "결과 없음" : `${count.current}/${count.total}`}
        </span>
        <button
          type="button"
          className="btn btn--icon"
          aria-label="이전"
          title="이전 ⇧Enter"
          disabled={none}
          onClick={() => onStep(-1)}
        >
          <ChevronUpIcon />
        </button>
        <button
          type="button"
          className="btn btn--icon"
          aria-label="다음"
          title="다음 Enter"
          disabled={none}
          onClick={() => onStep(1)}
        >
          <ChevronDownIcon />
        </button>
        <button type="button" className="btn btn--icon find-close" aria-label="닫기" title="닫기 Esc" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>
    </div>
  );
}
