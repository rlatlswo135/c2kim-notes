import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { FolderPlusIcon } from "./components/Icons";
import type { RenameResult } from "./components/RenameField";
import { SearchBox } from "./components/SearchBox";
import { SearchResults, type ResultTarget, type SearchResultsHandle } from "./components/SearchResults";
import { SideResizer } from "./components/SideResizer";
import { StatusBar } from "./components/StatusBar";
import { Toast } from "./components/Toast";
import { Toc } from "./components/Toc";
import { Tree, type PurgeResult, type TreeLoad } from "./components/Tree";
import { connection } from "./connect";
import { Editor, type EditorHandle } from "./editor/Editor";
import { createOutlineStore } from "./editor/outline";
import { SettingsDialog, type SettingsGroup } from "./components/settings/SettingsDialog";
import { GithubPane } from "./components/settings/GithubPane";
import { ScreenPane } from "./components/settings/ScreenPane";
import { SettingsBanner } from "./components/settings/SettingsBanner";
import { TextPane } from "./components/settings/TextPane";
import { ThemePane } from "./components/settings/ThemePane";
import { useSettings } from "./settings/useSettings";
import { hasAppMenu, hasModKey, shortcutLabel } from "./platform";
import { useNoteSearch, type SearchView } from "./search/useNoteSearch";
import { useNoteSession, type OpenOptions } from "./session/useNoteSession";
import type { FolderChange } from "./Root";
import { errorKind, store, type TreeNode } from "./store";
import { baseName, noteStem, parentDir, remapPath } from "./store/rules";
import { searchNeedle } from "./store/search";

/** 좁은 창(48rem 미만)에서는 목록과 편집 영역을 한 번에 하나만 보여 준다. */
const narrowWindow = window.matchMedia("(max-width: 48rem)");

/** 목록 너비(px): 기본 248, 최소 176, 최대 480이고 창 너비의 절반을 넘지 않는다. */
const SIDE_WIDTH = { default: 248, min: 176, max: 480 };
const SIDE_WIDTH_KEY = "c2kim-notes.sideWidth";

/** 조절해 둔 목록 너비. 앱을 다시 열어도(브라우저 모드는 새로고침해도) 남는다. 읽지 못하면 기본 너비. */
function loadSideWidth(): number {
  try {
    const value = Number(localStorage.getItem(SIDE_WIDTH_KEY));
    return Number.isFinite(value) && value > 0 ? value : SIDE_WIDTH.default;
  } catch {
    return SIDE_WIDTH.default;
  }
}

function saveSideWidth(width: number) {
  try {
    localStorage.setItem(SIDE_WIDTH_KEY, String(width));
  } catch {
    // 기억하지 못해도 지금 너비는 그대로 쓴다.
  }
}

/** 목록과 목차 칸을 넓혀도 편집 영역에 남기는 너비(px). 좁은 창의 경계(768px)에서 두 칸이 최소일 때도 남는다. */
const PAGE_MIN = 320;

/** 목차 칸의 너비(px): 기본 224, 최소 176, 최대 480이고 창 너비의 절반을 넘지 않는다(목록과 같은 규칙). */
const TOC_WIDTH = { default: 224, min: 176, max: 480 };
const TOC_WIDTH_KEY = "c2kim-notes.tocWidth";
const TOC_OPEN_KEY = "c2kim-notes.tocOpen";

/** 목차 칸의 열림 여부와 너비. 이 기기에 기억한다(앱을 다시 열어도 그대로). 처음에는 닫혀 있다. 읽지 못하면 기본값. */
function loadToc(): { open: boolean; width: number } {
  try {
    const width = Number(localStorage.getItem(TOC_WIDTH_KEY));
    return {
      open: localStorage.getItem(TOC_OPEN_KEY) === "true",
      width: Number.isFinite(width) && width > 0 ? width : TOC_WIDTH.default,
    };
  } catch {
    return { open: false, width: TOC_WIDTH.default };
  }
}

function saveToc(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 기억하지 못해도 지금 상태는 그대로 쓴다.
  }
}

function useWindowWidth(): number {
  const [width, setWidth] = useState(window.innerWidth);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return width;
}

interface Props {
  /** 노트 폴더가 바뀌어 새로 만든 노트 화면이면 그 결과. 설정 창의 `GitHub` 묶음을 연 채 시작한다. */
  folderChange?: FolderChange;
  /** 노트 폴더가 바뀌었다(설정에서 연결). 노트 화면을 새 폴더로 다시 만든다. */
  onFolderChanged: (change: FolderChange) => void;
}

export default function App({ folderChange, onFolderChanged }: Props) {
  // 앱을 열면 늘 펴진 상태로 시작하고, 접힘 여부는 기억하지 않는다(story.md).
  const [sideOpen, setSideOpen] = useState(true);
  const toggleSide = useCallback(() => setSideOpen((open) => !open), []);
  const [sideWidth, setSideWidth] = useState(loadSideWidth);
  const windowWidth = useWindowWidth();
  // 창 너비로 다시 그려질 때마다 다시 본다(useWindowWidth). 좁은 창에서는 목차 칸이 없다.
  const narrow = narrowWindow.matches;
  const [tocOpen, setTocOpen] = useState(() => loadToc().open);
  const [tocWidth, setTocWidth] = useState(() => loadToc().width);
  const tocShown = tocOpen && !narrow;
  // 두 칸을 함께 넓혀도 편집 영역에 PAGE_MIN이 남는다: 목록은 목차의 최소 너비를 남기고, 목차는 지금 목록 너비를 뺀 나머지까지.
  // 기억한 너비는 그대로 두고 보이는 너비만 줄이므로 창을 다시 넓히면 돌아온다.
  const sideMax = Math.min(SIDE_WIDTH.max, Math.floor(windowWidth / 2), windowWidth - PAGE_MIN - (tocShown ? TOC_WIDTH.min : 0));
  const sideWidthNow = Math.min(sideMax, Math.max(SIDE_WIDTH.min, sideWidth));
  const changeSideWidth = useCallback((width: number) => {
    setSideWidth(width);
    saveSideWidth(width);
  }, []);
  const tocMax = Math.min(TOC_WIDTH.max, Math.floor(windowWidth / 2), windowWidth - PAGE_MIN - (sideOpen ? sideWidthNow : 0));
  const tocWidthNow = Math.min(tocMax, Math.max(TOC_WIDTH.min, tocWidth));
  const changeTocWidth = useCallback((width: number) => {
    setTocWidth(width);
    saveToc(TOC_WIDTH_KEY, String(width));
  }, []);
  /** 목차 칸 여닫기. 좁은 창에서는 아무 일도 하지 않는다(기억해 둔 열림 여부도 그대로). */
  const toggleToc = useCallback(() => {
    if (narrowWindow.matches) return;
    setTocOpen((open) => {
      saveToc(TOC_OPEN_KEY, String(!open));
      return !open;
    });
  }, []);

  const [tree, setTree] = useState<TreeLoad>({ status: "loading" });
  /** 목록 위 검색창. 검색어가 있는 동안 목록 자리에 결과가 보인다. */
  const search = useNoteSearch(tree);
  const searchInput = useRef<HTMLInputElement>(null);
  const searchResults = useRef<SearchResultsHandle>(null);
  /** 검색창에 검색어가 있다(첫 결과를 기다리는 중 포함). 목록 작업이 시작될 때 본다. */
  const searching = useRef(false);
  searching.current = search.active;
  // 처음에는 최상위만 보이고 폴더는 모두 접혀 있다. 펼침 상태는 기억하지 않는다.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ path: string; seq: number; scrollOnly?: boolean } | null>(null);
  const requestFocus = useCallback(
    (path: string, scrollOnly = false) => setFocusRequest((r) => ({ path, seq: (r?.seq ?? 0) + 1, scrollOnly })),
    [],
  );
  /** 이름 바꾸기·이동·새 폴더는 한 번에 하나만 처리한다. 처리하는 동안 들어온 다른 요청은 무시한다. */
  const busy = useRef(false);
  /** 진행 중인 목록 작업(만들기·이름 바꾸기·옮기기·지우기·되살리기·영구 삭제). 노트 폴더를 떠나기 전에 끝을 기다린다. */
  const noteWork = useRef(new Set<Promise<unknown>>());
  const tracked = useCallback(
    <A extends unknown[], R>(work: (...args: A) => Promise<R>) =>
      (...args: A): Promise<R> => {
        const running = work(...args);
        noteWork.current.add(running);
        void running.finally(() => noteWork.current.delete(running)).catch(() => {});
        return running;
      },
    [],
  );
  /** 진행 중인 목록 작업이 모두 끝날 때까지(기다리는 동안 시작된 것까지) 기다린다. */
  const settleNotes = useCallback(async () => {
    while (noteWork.current.size > 0) await Promise.allSettled([...noteWork.current]);
  }, []);
  /** 처리하는 동안 고른 노트. 처리가 끝나면(경로가 바뀌었으면 바뀐 경로로) 연다. */
  const deferredOpen = useRef<{ node: TreeNode; options?: OpenOptions; onOpened?: () => void } | null>(null);
  /** 목록 다시 읽기의 차례. 늦게 끝난 앞의 조회가 새 목록을 덮지 않게 마지막 조회만 반영한다. */
  const reloadSeq = useRef(0);
  /** 휴지통의 항목. 노트 목록과 따로 읽는다: 휴지통을 읽지 못해도 노트 목록은 그대로다. */
  const [trash, setTrash] = useState<TreeLoad>({ status: "loading" });
  const trashSeq = useRef(0);

  // 노트는 열기에 성공했을 때만 선택된다(읽지 못하면 선택을 그대로 둔다).
  /** 이번 열기에서는 좁은 창이어도 목록을 접지 않는다: 검색 중에 만든 새 노트의 이름 입력 칸이 목록 안에 있다. */
  const keepList = useRef(false);
  const session = useNoteSession(
    useCallback((node: TreeNode) => {
      setSelected(node.path);
      // 좁은 창에서 노트를 고르면 목록을 접어 그 노트를 보여 준다(design.md).
      if (narrowWindow.matches && !keepList.current) setSideOpen(false);
    }, []),
  );
  const { doc } = session;
  /** 이 경로의 노트가 편집기에 들어오면 편집 영역을 보이고 포커스를 준다(새 노트의 이름 입력을 열지 못했을 때). */
  const focusWhenOpen = useRef<string | null>(null);
  /** 편집기에 들어와 있는 노트의 경로(그린 때의 값). */
  const shownPath = useRef<string | null>(null);
  shownPath.current = doc?.node.path ?? null;

  const setFolderExpanded = useCallback((path: string, open: boolean) => {
    setExpanded((prev) => {
      if (prev.has(path) === open) return prev;
      const next = new Set(prev);
      if (open) next.add(path);
      else next.delete(path);
      return next;
    });
  }, []);

  const { requestOpen, leaveCurrent, switchTo, changePath, removePath, showToast, ask, isAsking, flush, addCloseFlush } = session;
  /** 이 노트 폴더의 설정과 테마. */
  const look = useSettings(showToast);
  const { appearance } = look;
  // 창을 닫을 때 설정 파일 쓰기도 마친다.
  useEffect(() => addCloseFlush(look.flush, look.stay), [addCloseFlush, look.flush, look.stay]);
  /** 편집기의 글자 자리를 다시 재야 하는 때: 테마나 값이 바뀌었다. */
  const layoutKey = `${appearance.dataTheme} ${JSON.stringify(appearance.vars)}`;
  /** 설정 창. 열려 있는 동안 뒤의 노트 화면은 닿지 않고(`inert`) 노트 단축키도 듣지 않는다. 편집기는 내리지 않는다. */
  const [settingsOpen, setSettingsOpen] = useState(folderChange !== undefined);
  /** 같은 실행 동안 다시 열면 마지막에 본 묶음이 보인다. */
  const [settingsGroup, setSettingsGroup] = useState<SettingsGroup>(folderChange ? "github" : "theme");
  // 합친 노트를 올리지 못했으면 새 노트 화면이 뜨자마자 알린다.
  useEffect(() => {
    if (folderChange?.pushFailed) showToast("pushFailed");
    // 노트 화면을 만들 때 한 번.
  }, []);

  /**
   * 노트 폴더를 떠나기 전에(설정에서 연결해 폴더가 바뀔 때): 열린 노트를 저장하고 남은 설정 쓰기를 마친다. 둘 다 했으면 true이고
   * 그 뒤 설정은 새로 바꾸지 않는다. 하나라도 못 하면 토스트 `연결하지 못했습니다`를 띄우고 설정을 다시 받는다.
   * 떠난 뒤 폴더가 바뀌지 않았으면(연결 실패) `look.stay`.
   */
  const leaveFolder = useCallback(async () => {
    // 이미 시작한 목록 작업(새 노트 만들기 등)이 이 폴더에서 끝난 뒤에 떠난다: 합치기가 그 결과까지 가져간다.
    await settleNotes();
    const left = (await look.flush()) && (await flush());
    if (!left) {
      look.stay();
      showToast("connect");
    }
    return left;
  }, [settleNotes, look.flush, look.stay, flush, showToast]);
  /** 열린 노트의 편집기. 열린 노트가 없으면 null. */
  const editor = useRef<EditorHandle | null>(null);

  /** 좁은 창에서 목록이 보이고 있으면 접어 편집 영역을 보인다(그다음 편집기에 포커스를 줄 수 있다). */
  const showPage = useCallback(() => {
    if (narrowWindow.matches) flushSync(() => setSideOpen(false));
  }, []);
  // 편집기는 자식이라 이 효과보다 먼저 만들어진다(EditorHandle이 들어 있다).
  useEffect(() => {
    if (!doc || focusWhenOpen.current !== doc.node.path) return;
    focusWhenOpen.current = null;
    showPage();
    editor.current?.focus();
  }, [doc, showPage]);

  /**
   * 노트를 연다(목록·검색 결과가 같은 길을 쓴다). 이미 열린 노트면 다시 읽지 않고 열린 편집기에서 갈 줄로 가거나 포커스만 준다.
   * 열었거나 이미 열려 있었으면 true, 열지 못했거나 그만두었으면 false.
   */
  const openNote = useCallback(
    async (node: TreeNode, options: OpenOptions = {}) => {
      const result = await requestOpen(node, options);
      if (result === "current" && (options.goto || options.focus)) {
        // 좁은 창이면 숨은 편집기에 포커스를 주지 않게 편집 영역부터 보인다(열기가 예약한 목록 접기를 기다리지 않는다).
        showPage();
        if (options.goto) editor.current?.goToLine(options.goto);
        else editor.current?.focus();
      }
      return result !== null;
    },
    [requestOpen, showPage],
  );
  /** 열린 노트의 목차. 편집기가 쓰고 목차 칸이 읽는다. */
  const [outline] = useState(createOutlineStore);
  const settingsButton = useRef<HTMLButtonElement>(null);
  /** 닫으면 열린 노트의 편집 영역(커서 자리 그대로), 열린 노트가 없으면 설정 버튼으로 포커스가 간다. */
  const closeSettings = useCallback(() => {
    // 숫자·글꼴 칸은 떠날 때 값을 확정한다: 칸이 사라지기 전에 먼저 떠난다.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    flushSync(() => setSettingsOpen(false));
    if (editor.current) editor.current.focus();
    else settingsButton.current?.focus();
  }, []);
  /** 설정 창에서 끝날 때까지 기다려야 하는 일(노트를 저장하고 연결하는 중). 그동안 설정 창을 닫지 않는다. */
  const [settingsBusy, setSettingsBusy] = useState(false);
  const busyWork = useRef<Promise<unknown> | null>(null);
  // 그 일이 진행 중에 앱 창을 닫으면(빨간 버튼·⌘Q) 끝날 때까지(연결 또는 되돌림) 기다린 뒤 닫는다: 반쯤 복사된 채 끝나지 않는다.
  useEffect(
    () =>
      addCloseFlush(
        async () => {
          await busyWork.current?.catch(() => {});
          return true;
        },
        () => {},
      ),
    [addCloseFlush],
  );
  const onSettingsBusy = useCallback((work: Promise<unknown> | null) => {
    busyWork.current = work;
    setSettingsBusy(work !== null);
  }, []);
  const toggleSettings = useCallback(() => {
    if (settingsBusy) return;
    if (settingsOpen) closeSettings();
    else setSettingsOpen(true);
  }, [settingsOpen, settingsBusy, closeSettings]);

  /**
   * 파일 쪽 일을 한 뒤 목록을 다시 읽는다. 읽지 못하면 목록을 읽기 실패 상태로 두고 false다:
   * 그때는 바뀐 경로를 목록에 있는 것처럼 선택하거나 이름 입력 칸을 열지 않는다(파일 쪽 일은 이미 끝났다).
   */
  const reloadTree = useCallback(async () => {
    const seq = ++reloadSeq.current;
    let next: TreeLoad;
    try {
      next = { status: "ready", nodes: await store.listTree() };
    } catch {
      next = { status: "error" };
    }
    // 뒤에 시작한 조회가 있으면 이 결과는 버린다. 이어지는 선택·펼침·이름 입력도 하지 않는다(뒤의 조회를 부른 일이 맞춘다).
    if (seq !== reloadSeq.current) return false;
    setTree(next);
    return next.status === "ready";
  }, []);

  /** 휴지통을 다시 읽는다. 마지막 조회만 반영하고, 읽지 못하면 휴지통 줄만 읽지 못한 상태가 된다. */
  const reloadTrash = useCallback(async () => {
    const seq = ++trashSeq.current;
    let next: TreeLoad;
    try {
      next = { status: "ready", nodes: await store.listTrash() };
    } catch {
      next = { status: "error" };
    }
    if (seq === trashSeq.current) setTrash(next);
  }, []);

  useEffect(() => {
    void reloadTree();
    void reloadTrash();
  }, [reloadTree, reloadTrash]);

  /** 처리 구간을 끝낸다. 그동안 고른 노트가 있으면 이번 처리로 바뀐 경로(`change`)를 따라 연다. */
  const endBusy = useCallback(
    (change?: { from: string; to: string }) => {
      busy.current = false;
      const deferred = deferredOpen.current;
      deferredOpen.current = null;
      if (!deferred) return;
      const { node, options, onOpened } = deferred;
      const path = (change && remapPath(node.path, change.from, change.to)) ?? node.path;
      const fileName = baseName(path);
      void openNote(path === node.path ? node : { kind: "note", name: noteStem(fileName) ?? fileName, path }, options).then(
        (opened) => opened && onOpened?.(),
      );
    },
    [openNote],
  );

  /** `dir`과 그 위 폴더를 모두 펼친다. */
  const expandTo = useCallback((dir: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      for (let d = dir; d; d = parentDir(d)) next.add(d);
      return next;
    });
  }, []);

  /** 경로가 `from`에서 `to`로 바뀐 항목: 펼침 상태를 따라 옮기고 그 항목을 선택한다. */
  const followPath = useCallback((from: string, to: string) => {
    setExpanded((prev) => new Set([...prev].map((p) => remapPath(p, from, to) ?? p)));
    setSelected(to);
  }, []);

  /**
   * 끌어서 옮기기. 대상 폴더를 펼치고 옮긴 항목을 선택한다(옮긴 폴더의 펼침 상태는 그대로).
   * 같은 이름이 있거나 다른 이유로 실패하면 옮기지 않고 토스트로 알린다. 열린 노트를 먼저 저장하지 못해도 옮기지 않는다.
   */
  const moveEntry = useCallback(
    tracked(async (node: TreeNode, dir: string) => {
      if (busy.current) return;
      busy.current = true;
      let change: { from: string; to: string } | undefined;
      try {
        let to: string;
        try {
          to = await changePath(node.path, () => store.move(node.path, dir));
        } catch (e) {
          showToast(errorKind(e) === "exists" ? "moveExists" : "move");
          return;
        }
        change = { from: node.path, to };
        if (!(await reloadTree())) return;
        followPath(node.path, to);
        expandTo(dir);
      } finally {
        endBusy(change);
      }
    }),
    [changePath, reloadTree, followPath, expandTo, showToast, endBusy],
  );

  /**
   * 휴지통으로 지우기. 묻지 않는다. 지운 것과 그 아래의 펼침·선택·이름 입력을 지운다.
   * 열린 노트가 그 안에 있으면 먼저 저장한 뒤 편집 영역을 닫는다. 저장하지 못했거나 다른 이유로 실패하면 지우지 않고 토스트로 알린다.
   * 처리하는 동안 고른 노트 열기는 취소한다(끝난 뒤 다시 고른다). 지웠으면 true.
   */
  const deleteEntry = useCallback(
    tracked(async (node: TreeNode) => {
      if (busy.current) return false;
      busy.current = true;
      try {
        try {
          await removePath(node.path, () => store.trash(node.path));
        } catch {
          showToast("delete");
          return false;
        }
        const inside = (path: string | null) => path !== null && remapPath(path, node.path, node.path) !== null;
        setExpanded((prev) => new Set([...prev].filter((p) => !inside(p))));
        setSelected((s) => (inside(s) ? null : s));
        setRenaming((r) => (inside(r) ? null : r));
        await Promise.all([reloadTree(), reloadTrash()]);
        return true;
      } finally {
        deferredOpen.current = null;
        endBusy();
      }
    }),
    [removePath, reloadTree, reloadTrash, showToast, endBusy],
  );

  /**
   * 휴지통의 맨 위 단계 항목(`node`, 경로는 휴지통 기준)을 끌어 놓은 `dir`로 되살린다. 놓인 폴더를 펼치고 되살린 항목을 선택하며,
   * 떠 있는 휴지통에 가려져 있으면 보이게 스크롤한다(포커스는 옮기지 않는다). 같은 이름이 있거나 다른 이유로 실패하면
   * 되살리지 않고 토스트로 알린다. 처리하는 동안 고른 노트 열기는 취소한다.
   */
  const restoreEntry = useCallback(
    tracked(async (node: TreeNode, dir: string) => {
      if (busy.current) return;
      busy.current = true;
      try {
        let to: string;
        try {
          to = await store.restore(node.path, dir);
        } catch (e) {
          showToast(errorKind(e) === "exists" ? "restoreExists" : "restore");
          return;
        }
        const [listed] = await Promise.all([reloadTree(), reloadTrash()]);
        if (!listed) return;
        expandTo(dir);
        setSelected(to);
        requestFocus(to, true);
      } finally {
        deferredOpen.current = null;
        endBusy();
      }
    }),
    [reloadTree, reloadTrash, expandTo, requestFocus, showToast, endBusy],
  );

  /**
   * 휴지통의 것을 묻고 영구 삭제한다(`purge`: 맨 위 단계 항목 하나, 없으면 비우기). 확인 창이 닫힌 뒤에 결과를 돌려준다:
   * 취소면 `cancel`(다른 확인 창에 밀려 취소됐으면 `superseded`), 지웠으면 `done`, 실패하면 토스트를 띄우고 `failed`.
   * 실패해도 휴지통을 다시 읽어 남은 것을 그대로 보인다.
   */
  const purgeTrash = useCallback(
    tracked(async (purge: { node: TreeNode } | { count: number }): Promise<PurgeResult> => {
      if (busy.current) return "cancel";
      const ok = await ask("node" in purge ? { kind: "purge", name: purge.node.name } : { kind: "empty", count: purge.count });
      if (!ok) return isAsking() ? "superseded" : "cancel";
      if (busy.current) return "cancel";
      busy.current = true;
      try {
        let result: PurgeResult = "done";
        try {
          await ("node" in purge ? store.purge(purge.node.path) : store.emptyTrash());
        } catch {
          showToast("purge");
          result = "failed";
        }
        await reloadTrash();
        return result;
      } finally {
        deferredOpen.current = null;
        endBusy();
      }
    }),
    [ask, isAsking, reloadTrash, showToast, endBusy],
  );

  const startRename = useCallback((node: TreeNode) => {
    if (!busy.current) setRenaming(node.path);
  }, []);

  const cancelRename = useCallback(
    (node: TreeNode) => {
      setRenaming(null);
      requestFocus(node.path);
    },
    [requestFocus],
  );

  /**
   * 이름 바꾸기. 같은 이름이면 입력 칸을 그대로 두고(`exists`), 그 밖의 실패(열린 노트를 저장하지 못한 경우 포함)는
   * 토스트를 띄우고 원래 이름으로 둔다. 바꾸면 새 정렬 자리의 그 줄을 선택하고 포커스를 준다.
   */
  const renameEntry = useCallback(
    tracked(async (node: TreeNode, name: string): Promise<RenameResult> => {
      if (busy.current) return "busy";
      busy.current = true;
      let change: { from: string; to: string } | undefined;
      try {
        let to: string;
        try {
          to = await changePath(node.path, () => store.rename(node.path, name));
        } catch (e) {
          if (errorKind(e) === "exists") return "exists";
          showToast("rename");
          setRenaming(null);
          requestFocus(node.path);
          return "done";
        }
        change = { from: node.path, to };
        setRenaming(null);
        if (await reloadTree()) {
          followPath(node.path, to);
          requestFocus(to);
        }
        return "done";
      } finally {
        endBusy(change);
      }
    }),
    [changePath, reloadTree, followPath, requestFocus, showToast, endBusy],
  );
  const confirmOpen = session.confirm !== null;

  /** 새 노트·새 폴더를 만들 곳: 폴더가 선택돼 있으면 그 폴더, 노트가 선택돼 있으면 그 노트의 폴더, 아무것도 없으면 최상위. */
  const targetDir = useCallback(() => {
    const selectedNode = selected && tree.status === "ready" ? findNode(tree.nodes, selected) : null;
    return !selectedNode ? "" : selectedNode.kind === "folder" ? selectedNode.path : parentDir(selectedNode.path);
  }, [selected, tree]);

  /**
   * 새 노트를 `dir`에 만든다. 대상 폴더를 펼치고, 만든 노트를 선택해 열어 본문에 커서를 둔다.
   * 목록이 접혀 있으면 접힌 채 둔다.
   */
  const createNoteIn = useCallback(tracked(async (dir: string) => {
    deferredOpen.current = null;
    // 검색어가 있으면(첫 결과를 기다리는 중 포함) 목록으로 돌아간다: 새 노트가 목록에 보이고 그 이름을 바로 고칠 수 있어야 한다
    // (story.md 범위 4, 완료 조건 6).
    const fromSearch = searching.current;
    search.clear();
    const turn = await leaveCurrent();
    if (turn === null) return;
    let path: string;
    try {
      path = await store.createNote(dir);
    } catch {
      showToast("create");
      return;
    }
    const fileName = path.slice(path.lastIndexOf("/") + 1);
    const node: TreeNode = { kind: "note", name: noteStem(fileName) ?? fileName, path };
    const listed = await reloadTree();
    if (listed) expandTo(dir);
    // 그사이 다른 노트를 열었으면 그 노트를 덮지 않는다(새 노트는 목록에만 남는다).
    // 검색어가 있을 때 만들었으면 본문 대신 목록의 새 줄을 이름 입력 칸으로 연다(좁은 창이어도 목록을 둔다).
    // 평소에는 본문에 커서를 둔다.
    const toRename = fromSearch && listed;
    keepList.current = toRename;
    let opened: boolean;
    try {
      opened = await switchTo(turn, node, { content: "", format: { crlf: false, bom: false } }, !toRename);
    } finally {
      keepList.current = false;
    }
    if (!opened || !toRename) return;
    // 그사이 다른 목록 작업이 시작돼 이름 입력을 열 수 없으면 편집기로 포커스를 준다(편집기가 들어온 뒤에).
    if (!busy.current) setRenaming(path);
    else if (shownPath.current === path && editor.current) {
      showPage();
      editor.current.focus();
    } else focusWhenOpen.current = path;
  }), [leaveCurrent, switchTo, showToast, reloadTree, expandTo, search.clear, showPage]);

  const createNote = useCallback(() => createNoteIn(targetDir()), [createNoteIn, targetDir]);

  /**
   * 새 폴더를 `dir`에 만든다(`새 폴더`, 있으면 `새 폴더 2` …). 대상 폴더를 펼치고 새 폴더를 선택한 뒤
   * 바로 이름 바꾸기 상태로 들어간다. 열린 노트와 저장에는 영향이 없다.
   */
  const createFolderIn = useCallback(
    tracked(async (dir: string) => {
      if (busy.current) return;
      busy.current = true;
      // 검색 중이면 목록으로 돌아간다: 새 폴더의 이름을 바로 고칠 수 있어야 한다.
      search.clear();
      // 만들기부터 목록 반영·선택·이름 입력까지 한 처리 구간이다. 그동안 다른 요청은 무시한다.
      try {
        let path: string;
        try {
          path = await store.createFolder(dir);
        } catch {
          showToast("createFolder");
          return;
        }
        if (!(await reloadTree())) return;
        expandTo(dir);
        setSelected(path);
        setRenaming(path);
      } finally {
        endBusy();
      }
    }),
    [showToast, reloadTree, expandTo, endBusy, search.clear],
  );

  /** 마지막에 연 `본문`의 줄. 그 결과(`view`)가 보이는 동안만 표시한다: 다시 찾으면 지워진다. */
  const [lastOpened, setLastOpened] = useState<{ view: SearchView; path: string; line: number } | null>(null);

  /**
   * 검색 결과를 연다. 여는 길은 목록에서 노트를 고를 때와 같다(저장하지 못했으면 묻고, 그만두면 이동도 하지 않는다).
   * `본문`의 줄이면 그 줄의 일치한 말 앞으로, `노트`의 줄이면 문서 맨 앞에 커서를 두고 포커스는 편집기로 간다.
   * 이미 열린 노트면 다시 열지 않고 커서만 옮긴다(`노트`의 줄이면 포커스만).
   */
  const openResult = useCallback(
    (target: ResultTarget, view: SearchView | null = search.view) => {
      const node: TreeNode = { kind: "note", name: target.name, path: target.path };
      // 커서는 그 결과를 찾은 검색어 앞에 둔다(그 뒤 고쳐 입력 중인 글자가 아니다).
      const needle = view?.status === "ready" ? view.needle : searchNeedle(search.query);
      const options: OpenOptions = { focus: true, goto: target.line && { line: target.line.line, needle } };
      // 마지막에 연 줄 표시는 실제로 연 뒤에만 남긴다(읽기 실패·확인 창에서 그만두면 그대로).
      const onOpened = () => {
        if (target.line && view) setLastOpened({ view, path: target.path, line: target.line.line });
      };
      if (busy.current) {
        // 목록에서 고를 때처럼 이름 바꾸기·이동이 끝난 뒤 (바뀐 경로로) 연다. 갈 줄과 포커스도 그때 한다.
        deferredOpen.current = { node, options, onOpened };
        return;
      }
      void openNote(node, options).then((opened) => opened && onOpened());
    },
    [openNote, search.query, search.view],
  );

  /** 검색창의 Enter: 기다리지 않고 지금 검색어로 찾아 맨 위 결과를 연다. */
  const openTopResult = useCallback(async () => {
    const view = await search.searchNow();
    if (view?.status !== "ready") return;
    const { names, bodies } = view.result;
    if (names[0]) openResult(names[0], view);
    else if (bodies[0]) openResult({ name: bodies[0].name, path: bodies[0].path, line: bodies[0].lines[0] }, view);
  }, [search.searchNow, openResult]);

  /** ⌘P·⌘⇧F: 검색창으로 가서 안의 글자를 모두 선택한다. 목록이 접혀 있으면 편다. */
  const focusSearch = useCallback(() => {
    flushSync(() => setSideOpen(true));
    searchInput.current?.focus();
    searchInput.current?.select();
  }, []);

  const activate = useCallback(
    (node: TreeNode) => {
      if (node.kind === "folder") {
        // 폴더 클릭은 저장과 무관하게 선택과 펼침/접힘만 바꾼다. 처리 중에 미뤄 둔 노트 열기는 취소한다.
        deferredOpen.current = null;
        setSelected(node.path);
        setFolderExpanded(node.path, !expanded.has(node.path));
      } else if (busy.current) {
        // 이름 바꾸기·이동을 처리하는 동안 고른 노트는 끝난 뒤 바뀐 경로로 연다(목록이 아직 옛 경로를 보일 수 있다).
        // 그 전에 폴더를 고르거나 선택을 풀거나 새 노트를 만들면 이 보류는 취소된다.
        deferredOpen.current = { node };
      } else {
        void requestOpen(node);
      }
    },
    [expanded, setFolderExpanded, requestOpen],
  );

  // 앱 메뉴의 `설정…`(⌘,). 확인 창이 떠 있는 동안에는 듣지 않는다(키로 누른 것과 같다).
  useEffect(
    () =>
      connection.onSettingsRequested(() => {
        if (!confirmOpen) toggleSettings();
      }),
    [confirmOpen, toggleSettings],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // 한글 입력 중에는 e.key가 ₩로 오므로 물리 키(e.code)도 본다.
      // 확인 창이 열려 있는 동안에는 단축키를 받지 않는다(창의 답을 먼저 받는다).
      // Shift를 함께 누른 키는 그 조합으로 정한 것만 받는다(⌘⇧\는 목차, ⌘⇧N은 아무것도 하지 않는다).
      if (confirmOpen || !hasModKey(e) || e.altKey) return;
      const shift = e.shiftKey;
      const key = e.key.toLowerCase();
      if (!shift && (e.key === "," || e.code === "Comma")) {
        // macOS 실제 앱은 앱 메뉴의 `설정…`이 받는다.
        if (hasAppMenu) return;
        e.preventDefault();
        toggleSettings();
      } else if (settingsOpen) {
        // 설정 창이 열려 있는 동안 노트 단축키는 듣지 않는다.
        return;
      } else if (!shift && (e.key === "\\" || e.code === "Backslash")) {
        e.preventDefault();
        toggleSide();
      } else if (!shift && (key === "n" || e.code === "KeyN")) {
        e.preventDefault();
        void createNote();
      } else if (shift && (e.key === "\\" || e.key === "|" || e.code === "Backslash")) {
        e.preventDefault();
        toggleToc();
      } else if (!shift && (key === "f" || e.code === "KeyF")) {
        // 노트가 열려 있지 않으면 아무 일도 하지 않는다(브라우저의 찾기 창도 뜨지 않는다).
        e.preventDefault();
        if (editor.current) {
          showPage();
          editor.current.openFind();
        }
      } else if ((!shift && (key === "p" || e.code === "KeyP")) || (shift && (key === "f" || e.code === "KeyF"))) {
        e.preventDefault();
        focusSearch();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleSide, toggleToc, createNote, focusSearch, showPage, confirmOpen, settingsOpen, toggleSettings]);

  return (
    <div
      className="app"
      data-side={sideOpen ? "open" : "closed"}
      data-side-pos={look.settings.sidePosition}
      data-toc={tocShown ? "open" : "closed"}
      data-theme={appearance.dataTheme}
      style={{ ...appearance.vars, "--side-w": `${sideWidthNow}px`, "--toc-w": `${tocWidthNow}px` } as CSSProperties}
    >
      <h1 className="visually-hidden">Mindleaf</h1>
      <aside className="side" inert={settingsOpen}>
        <div className="side-head">
          <div className="side-actions">
            <button type="button" className="btn btn--primary btn--block" onClick={() => void createNote()}>
              <span>새 노트</span>
              <kbd>{shortcutLabel("N")}</kbd>
            </button>
            <button
              type="button"
              className="btn btn--square"
              aria-label="새 폴더"
              title="새 폴더"
              onClick={() => void createFolderIn(targetDir())}
            >
              <FolderPlusIcon />
            </button>
          </div>
          <SearchBox
            value={search.query}
            onChange={search.setQuery}
            inputRef={searchInput}
            waiting={search.waiting}
            // 검색은 저장된 내용을 본다: 검색창으로 갈 때 먼저 저장한다.
            onFocus={() => search.waitForSave(flush())}
            onEnter={() => void openTopResult()}
            onDown={() => searchResults.current?.focusFirst()}
            onLeave={() => {
              if (!editor.current) {
                searchInput.current?.blur();
                return;
              }
              showPage();
              editor.current.focus();
            }}
          />
        </div>
        <Tree
          load={tree}
          trash={trash}
          expanded={expanded}
          selected={selected}
          openNote={doc?.node.path ?? null}
          onActivate={activate}
          onSetExpanded={setFolderExpanded}
          renaming={renaming}
          onRenameStart={startRename}
          onRenameSubmit={renameEntry}
          onRenameCancel={cancelRename}
          focusRequest={focusRequest}
          onNewNote={(dir) => void createNoteIn(dir)}
          onNewFolder={(dir) => void createFolderIn(dir)}
          onClearSelection={() => {
            deferredOpen.current = null;
            setSelected(null);
          }}
          onMove={(node, dir) => void moveEntry(node, dir)}
          onDelete={deleteEntry}
          onRestore={(node, dir) => void restoreEntry(node, dir)}
          onPurge={(node) => purgeTrash({ node })}
          onEmptyTrash={(count) => purgeTrash({ count })}
          // 첫 결과가 올 때까지는 목록을 그대로 둔다(design.md 화면 1: 앞의 내용이 그대로 보인다).
          results={
            search.active && search.view ? (
              <SearchResults
                ref={searchResults}
                view={search.view}
                openNote={doc?.node.path ?? null}
                lastOpened={lastOpened?.view === search.view ? lastOpened : null}
                onOpen={(target) => openResult(target)}
                onExitTop={() => searchInput.current?.focus()}
              />
            ) : undefined
          }
        />
      </aside>
      {/* 좁은 창에서는 CSS가 숨긴다. 목록을 접은 동안에는 없다 */}
      {sideOpen && !settingsOpen && (
        <SideResizer
          width={sideWidthNow}
          min={SIDE_WIDTH.min}
          max={sideMax}
          onChange={changeSideWidth}
          onReset={() => changeSideWidth(SIDE_WIDTH.default)}
          side={look.settings.sidePosition}
        />
      )}
      <main className="page" inert={settingsOpen}>
        {doc && (
          <Editor
            key={doc.key}
            initialContent={doc.content}
            autoFocus={doc.autoFocus}
            label={`${doc.node.name} 본문`}
            layoutKey={layoutKey}
            goto={doc.goto}
            highlight={searchNeedle(search.query)}
            handleRef={editor}
            outline={outline}
            images={{
              notePath: doc.node.path,
              read: (path) => store.readImage(path),
              save: (bytes) => store.saveImage(bytes),
              pick: () => store.pickImage(),
              onFail: showToast,
            }}
            onChange={session.edit}
          />
        )}
        {tree.status === "ready" && !doc && (
          <div className="empty">
            <h2>노트를 선택하세요</h2>
            <p>목록에서 노트를 고르거나 새 노트를 만드세요.</p>
          </div>
        )}
      </main>
      {/* 목차 칸: 편집 영역 옆, 목록의 반대편 */}
      {tocShown && <Toc outline={outline} onGo={(from) => editor.current?.goToHeading(from)} inert={settingsOpen} />}
      {tocShown && !settingsOpen && (
        <SideResizer
          width={tocWidthNow}
          min={TOC_WIDTH.min}
          max={tocMax}
          onChange={changeTocWidth}
          onReset={() => changeTocWidth(TOC_WIDTH.default)}
          side={look.settings.sidePosition === "left" ? "right" : "left"}
          label="목차 너비"
          className="toc-resizer"
        />
      )}
      <StatusBar
        sideOpen={sideOpen}
        sidePosition={look.settings.sidePosition}
        onToggleSide={toggleSide}
        notePath={doc?.node.path ?? null}
        noteName={doc?.node.name ?? null}
        saveStatus={session.status}
        settingsOpen={settingsOpen}
        onOpenSettings={toggleSettings}
        settingsButtonRef={settingsButton}
        tocOpen={tocShown}
        onToggleToc={toggleToc}
        inert={settingsOpen}
      />
      {settingsOpen && (
        <SettingsDialog
          group={settingsGroup}
          onGroupChange={setSettingsGroup}
          onClose={closeSettings}
          busy={settingsBusy}
          banner={
            look.broken && (
              <SettingsBanner
                onRebuild={async () => {
                  // 다시 만들면 안내 줄이 사라지므로 포커스는 고른 묶음 줄로 간다.
                  if ((await ask({ kind: "resetSettings" })) && (await look.rebuild())) {
                    document.getElementById(`settings-tab-${settingsGroup}`)?.focus();
                  }
                }}
                onOpenFile={() => void look.openSettingsFile()}
              />
            )
          }
        >
          {settingsGroup === "theme" && (
            <ThemePane look={look} ask={ask} disabled={look.broken} onSaveFailed={() => showToast("settingsSave")} />
          )}
          {settingsGroup === "text" && <TextPane look={look} disabled={look.broken} layoutKey={layoutKey} />}
          {settingsGroup === "screen" && <ScreenPane look={look} disabled={look.broken} layoutKey={layoutKey} />}
          {settingsGroup === "github" && (
            <GithubPane
              ask={ask}
              showToast={showToast}
              settleNotes={settleNotes}
              leaveFolder={leaveFolder}
              stayInFolder={look.stay}
              onFolderChanged={onFolderChanged}
              onBusy={onSettingsBusy}
              focusTitle={folderChange !== undefined}
            />
          )}
        </SettingsDialog>
      )}
      {session.toast && <Toast kind={session.toast.kind} id={session.toast.id} onClose={session.dismissToast} />}
      {session.confirm && (
        <ConfirmDialog key={session.confirmId} request={session.confirm} onResult={session.answerConfirm} />
      )}
    </div>
  );
}

function findNode(nodes: TreeNode[], path: string): TreeNode | null {
  for (const node of nodes) {
    if (node.path === path) return node;
    if (node.kind === "folder" && path.startsWith(`${node.path}/`)) return findNode(node.children, path);
  }
  return null;
}
