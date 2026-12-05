import { forwardRef, useImperativeHandle, useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import type { SearchView } from "../search/useNoteSearch";
import { findAll } from "../store/search";
import { AlertIcon } from "./Icons";
import { NameTip, useNameTip } from "./NameTip";

/** 연 결과: `노트`의 줄이면 `line`이 없고, `본문`의 줄이면 그 줄의 번호와 (결과가 나왔을 때의) 글자. */
export interface ResultTarget {
  name: string;
  path: string;
  line?: { line: number; text: string };
}

export interface SearchResultsHandle {
  /** 첫 결과로 포커스를 옮긴다(검색창의 ↓). */
  focusFirst: () => void;
}

interface Props {
  /** 아직 첫 결과를 기다리는 중이면 null(빈 자리). */
  view: SearchView | null;
  openNote: string | null;
  /** 누르거나 Enter로 연 `본문`의 줄. 그 줄에 선택 바탕이 남는다. */
  lastOpened: { path: string; line: number } | null;
  onOpen: (target: ResultTarget) => void;
  /** 맨 위 결과에서 ↑: 검색창으로. */
  onExitTop: () => void;
}

/** 일치한 말 앞이 이 글자 수를 넘으면 앞을 줄인다. */
const LEAD_MAX = 30;
/** 줄일 때 일치한 말 앞에 남기는 글자 수(그보다 앞의 마지막 띄어쓰기 뒤부터). */
const LEAD_KEEP = 15;
/** 일치한 말 뒤로 넣는 글자 수(긴 문단 한 줄이 통째로 들어가지 않게). */
const TAIL_MAX = 120;

/**
 * 목록 자리의 검색 결과: `노트`(이름 일치)와 `본문`(노트 이름 아래 일치한 줄). 결과 전체가 한 번의 탭 정지이고
 * 안에서 ↑·↓로 누를 수 있는 줄만 오가며 Enter로 연다.
 */
export const SearchResults = forwardRef<SearchResultsHandle, Props>(function SearchResults(
  { view, openNote, lastOpened, onOpen, onExitTop },
  ref,
) {
  const listRef = useRef<HTMLUListElement>(null);
  const { tip, schedule, hide } = useNameTip();
  const options = () => [...(listRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];

  useImperativeHandle(ref, () => ({ focusFirst: () => options()[0]?.focus() }), []);

  if (!view) return <div className="results" aria-busy="true" />;
  if (view.status === "error") {
    return (
      <div className="results">
        <div className="res-msg" role="alert">
          <strong>
            <AlertIcon />
            검색하지 못했습니다
          </strong>
          <p>검색어를 고치면 다시 찾습니다.</p>
        </div>
      </div>
    );
  }
  const { result, needle } = view;
  if (result.names.length === 0 && result.bodies.length === 0) {
    return (
      <div className="results">
        <p className="res-msg">결과 없음</p>
      </div>
    );
  }

  /** 키보드 포커스는 한 줄에만(탭 정지 하나): 처음에는 첫 줄. */
  let first = true;
  const tabIndex = () => {
    const t = first ? 0 : -1;
    first = false;
    return t;
  };

  function onKeyDown(e: KeyboardEvent<HTMLUListElement>) {
    const rows = options();
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (e.key === "ArrowUp" && at === 0) onExitTop();
      else focusRow(rows, rows[Math.min(rows.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)))]);
    } else if (e.key === "Enter") {
      e.preventDefault();
      rows[at].click();
    }
  }

  return (
    <div className="results" onScroll={hide}>
      <ul ref={listRef} role="listbox" aria-label="검색 결과" onKeyDown={onKeyDown}>
        {result.names.length > 0 && (
          <li className="res-label" role="presentation">
            노트
          </li>
        )}
        {result.names.map((n) => {
          const dir = folderText(n.path);
          return (
            <li
              key={n.path}
              className="row res"
              role="option"
              aria-selected={false}
              aria-current={n.path === openNote ? "page" : undefined}
              tabIndex={tabIndex()}
              onClick={(e) => select(e.currentTarget, () => onOpen(n))}
              onPointerEnter={(e) => schedule(e.currentTarget, dir ? `${dir} / ${n.name}` : n.name)}
              onPointerLeave={hide}
            >
              <span className="name">{marked(n.name.normalize("NFC"), needle)}</span>
              {dir && <span className="res-path">{dir}</span>}
            </li>
          );
        })}
        {result.bodies.length > 0 && (
          <li className="res-label" role="presentation">
            본문
          </li>
        )}
        {result.bodies.map((b) => {
          const dir = folderText(b.path);
          return [
            <li
              key={b.path}
              className="res-note"
              role="presentation"
              aria-current={b.path === openNote ? "page" : undefined}
              onPointerEnter={(e) => schedule(e.currentTarget, dir ? `${dir} / ${b.name}` : b.name)}
              onPointerLeave={hide}
            >
              <span className="name">{b.name.normalize("NFC")}</span>
              {dir && <span className="res-path">{dir}</span>}
            </li>,
            ...b.lines.map((l) => {
              const opened = lastOpened?.path === b.path && lastOpened.line === l.line;
              return (
                <li
                  key={`${b.path}:${l.line}`}
                  className={opened ? "row res res--line is-selected" : "row res res--line"}
                  style={{ "--d": 1 } as CSSProperties}
                  role="option"
                  aria-selected={opened}
                  aria-label={`${b.name}: ${l.text.trim()}`}
                  tabIndex={tabIndex()}
                  onClick={(e) => select(e.currentTarget, () => onOpen({ name: b.name, path: b.path, line: l }))}
                >
                  <span className="snip">{marked(clip(l.text.trim(), needle), needle)}</span>
                </li>
              );
            }),
            b.more > 0 && (
              <li key={`${b.path}:more`} className="res-more" role="presentation">
                외 {b.more}곳
              </li>
            ),
          ];
        })}
        {result.truncated && (
          <li className="res-over" role="presentation">
            결과가 더 있습니다. 검색어를 더 입력해 보세요.
          </li>
        )}
      </ul>
      {tip && <NameTip {...tip} />}
    </div>
  );
});

/** 누른 줄을 탭 정지로 삼고 연다. */
function select(row: HTMLElement, open: () => void) {
  focusRow([...(row.parentElement?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])], row);
  open();
}

/** 탭 정지를 `row`로 옮기고 포커스를 준다(스크롤 밖이면 보이는 자리로 온다). */
function focusRow(rows: HTMLElement[], row: HTMLElement) {
  for (const r of rows) r.tabIndex = r === row ? 0 : -1;
  row.focus();
}

/** 노트가 든 폴더 경로(`업무 / 주간`). 맨 위 단계면 빈 글자. */
function folderText(path: string): string {
  return path.split("/").slice(0, -1).join(" / ").normalize("NFC");
}

/** 일치한 말 앞이 길면 그 말 앞 15자보다 앞의 마지막 띄어쓰기 뒤부터 `…`을 붙여 보이고, 일치한 말 뒤는 120자까지. */
function clip(text: string, needle: string): string {
  const hit = findAll(text, needle)[0];
  if (!hit) return text.slice(0, TAIL_MAX);
  let start = 0;
  if (hit.from > LEAD_MAX) {
    const space = text.lastIndexOf(" ", hit.from - LEAD_KEEP);
    start = space < 0 ? hit.from : space + 1;
  }
  return (start > 0 ? "…" : "") + text.slice(start, hit.to + TAIL_MAX);
}

/** 일치한 말을 모두 `.hit`으로 감싼다. */
function marked(text: string, needle: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const { from, to } of findAll(text, needle)) {
    if (from > at) out.push(text.slice(at, from));
    out.push(
      <mark key={from} className="hit">
        {text.slice(from, to)}
      </mark>,
    );
    at = to;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}
