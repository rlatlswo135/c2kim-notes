import { useCallback, useEffect, useRef, useState } from "react";
import { store, type SearchResult } from "../store";
import { searchNeedle } from "../store/search";

/** 입력을 멈추고 이만큼 뒤에 찾는다. */
const DEBOUNCE_MS = 200;
/** 답이 이만큼 넘게 늦으면 검색창에 기다림 점을 보인다. */
const WAIT_MS = 500;

/** 보이는 결과. `needle`은 이 결과를 찾은 검색어(입력 중인 글자가 아니다): 결과의 일치 표시는 이것으로 한다. */
export type SearchView = { status: "ready"; result: SearchResult; needle: string } | { status: "error" };

/**
 * 목록 위 검색창의 검색어와 결과. 입력을 멈춘 지 0.2초 뒤에 찾고, 새 결과가 오기 전까지는 앞의 결과가 보인다
 * (보이기만 한다: 검색어를 바꾸면 진행 중인 찾기와 그 Enter는 무효다). 검색어가 있는 동안 목록이 바뀌면(`tree`가 바뀌면)
 * 바로 다시 찾는다. 노트를 저장할 때는 다시 찾지 않는다.
 */
export function useNoteSearch(tree: unknown) {
  const [query, setQueryState] = useState("");
  const [view, setView] = useState<SearchView | null>(null);
  const [waiting, setWaiting] = useState(false);
  const needle = searchNeedle(query);
  /** 찾기의 차례. 늦게 온 앞의 답이 새 결과를 덮지 않는다. */
  const seq = useRef(0);
  const debounce = useRef<ReturnType<typeof setTimeout>>(undefined);
  const queryRef = useRef(query);
  queryRef.current = query;
  /** 검색창으로 갈 때 시작한 저장. 찾기는 이것이 끝난 뒤에 저장된 내용을 본다. */
  const saving = useRef<Promise<unknown>>(Promise.resolve());

  const run = useCallback(async (q: string): Promise<SearchView | null> => {
    clearTimeout(debounce.current);
    const id = ++seq.current;
    const wait = setTimeout(() => {
      if (id === seq.current) setWaiting(true);
    }, WAIT_MS);
    let next: SearchView;
    try {
      await saving.current.catch(() => {});
      if (id !== seq.current) return null;
      next = { status: "ready", result: await store.search(q), needle: searchNeedle(q) };
    } catch {
      next = { status: "error" };
    } finally {
      clearTimeout(wait);
    }
    if (id !== seq.current) return null;
    setWaiting(false);
    setView(next);
    return next;
  }, []);

  useEffect(() => {
    // 검색어가 바뀌면 진행 중인 찾기(Enter로 시작한 것 포함)의 답은 버린다. 보이는 결과는 새 결과가 올 때까지 둔다.
    ++seq.current;
    setWaiting(false);
    if (!needle) {
      // 비우면(공백만 남아도) 찾지 않고 목록으로 돌아온다.
      clearTimeout(debounce.current);
      setView(null);
      return;
    }
    debounce.current = setTimeout(() => void run(queryRef.current), DEBOUNCE_MS);
    return () => clearTimeout(debounce.current);
  }, [query, needle, run]);

  // 목록이 바뀌면(이름 바꾸기·옮기기·삭제·되살리기) 기다리지 않고 다시 찾는다.
  useEffect(() => {
    if (searchNeedle(queryRef.current)) void run(queryRef.current);
  }, [tree, run]);

  useEffect(() => () => clearTimeout(debounce.current), []);

  return {
    query,
    setQuery: setQueryState,
    clear: useCallback(() => setQueryState(""), []),
    /** 검색창으로 갈 때 시작한 저장(`work`)이 끝난 뒤에 찾는다. 실패해도 찾는다(저장된 내용을 본다). */
    waitForSave: useCallback((work: Promise<unknown>) => {
      saving.current = work;
    }, []),
    /** 검색어가 있다(목록 대신 결과 자리를 보인다). */
    active: needle !== "",
    view: needle ? view : null,
    /** 0.5초 넘게 답을 기다리는 중. */
    waiting: needle !== "" && waiting,
    /** 기다리지 않고 지금 검색어로 찾는다(Enter). 검색어가 비었거나 뒤의 찾기에 밀리면 null. */
    searchNow: useCallback(() => (searchNeedle(queryRef.current) ? run(queryRef.current) : Promise.resolve(null)), [run]),
  };
}
