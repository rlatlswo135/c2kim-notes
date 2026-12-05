import type { KeyboardEvent, RefObject } from "react";
import { shortcutLabel } from "../platform";
import { CloseIcon, SearchIcon } from "./Icons";

interface Props {
  value: string;
  onChange: (value: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
  /** 0.5초 넘게 답을 기다리는 중: 돋보기 자리에 기다림 점. */
  waiting: boolean;
  /** 포커스가 들어왔다(열린 노트의 저장을 먼저 한다). */
  onFocus: () => void;
  /** Enter: 맨 위 결과를 연다. */
  onEnter: () => void;
  /** ↓: 결과로 내려간다. */
  onDown: () => void;
  /** 검색어가 빈 채 Esc: 편집 영역으로 간다. */
  onLeave: () => void;
}

/** 목록 머리의 검색창: 돋보기 · 입력 · 단축키 표시(비었을 때) 또는 `검색어 지우기`(글자가 있을 때). */
export function SearchBox({ value, onChange, inputRef, waiting, onFocus, onEnter, onDown, onLeave }: Props) {
  /** Esc·`검색어 지우기`: 검색어가 있으면 지우고 포커스는 검색창에 남는다. 비어 있으면 편집 영역으로. */
  function clearOrLeave() {
    if (value) {
      onChange("");
      inputRef.current?.focus();
    } else {
      onLeave();
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    // 한글 조합 중의 Enter·Esc는 조합을 끝내는 키다.
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      onEnter();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      onDown();
    } else if (e.key === "Escape") {
      e.preventDefault();
      clearOrLeave();
    }
  }

  return (
    <div className="search" role="search">
      {waiting ? <span className="search-wait" role="status" aria-label="찾는 중" /> : <SearchIcon />}
      <input
        ref={inputRef}
        type="search"
        placeholder="노트 검색"
        aria-label="노트 검색"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={onFocus}
        onKeyDown={onKeyDown}
      />
      {value ? (
        <button
          type="button"
          className="search-clear"
          aria-label="검색어 지우기"
          title="검색어 지우기 Esc"
          onClick={clearOrLeave}
        >
          <CloseIcon />
        </button>
      ) : (
        <kbd>{shortcutLabel("P")}</kbd>
      )}
    </div>
  );
}
