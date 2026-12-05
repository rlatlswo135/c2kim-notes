import { useCallback, useEffect, useRef, useState } from "react";
import type { SaveStatus } from "../components/StatusBar";
import type { LineTarget } from "../editor/Editor";
import { store, StoreError, type NoteFile, type TreeNode } from "../store";
import { baseName, noteStem, remapPath } from "../store/rules";
import { createSaver, type Saver } from "./saver";

export type ToastKind =
  | "save"
  | "open"
  | "create"
  | "createFolder"
  | "rename"
  | "move"
  | "moveExists"
  | "delete"
  | "restore"
  | "restoreExists"
  | "purge"
  | "settingsRead"
  | "settingsSave"
  | "themeImport"
  | "openFile"
  | "logout"
  | "connect"
  | "pushFailed"
  | "imageType"
  | "imageSize"
  | "imageSave";
/** 확인 창의 종류와 문구에 들어가는 값. */
export type ConfirmRequest =
  | { kind: "move" }
  | { kind: "close" }
  | { kind: "purge"; name: string }
  | { kind: "empty"; count: number }
  | { kind: "logout" }
  | { kind: "deleteTheme"; name: string }
  | { kind: "resetSettings" };

export interface OpenDoc {
  node: TreeNode;
  content: string;
  /** 열 때마다 새 값. 편집기는 이 값이 바뀌면 문서를 갈아 끼운다. */
  key: number;
  autoFocus: boolean;
  /** 열자마자 갈 줄(검색 결과의 `본문` 줄). */
  goto?: LineTarget;
}

/** 노트를 여는 방식: 열면서 편집기에 포커스를 줄지, 갈 줄이 있는지(검색 결과로 열 때). */
export interface OpenOptions {
  focus?: boolean;
  goto?: LineTarget;
}

/**
 * 열린 노트와 그 자동 저장(saver.ts), 저장 실패 토스트, 버릴지 묻는 확인 창.
 * 다른 노트로 바꾸거나 창을 닫을 때 먼저 저장하고, 실패하면 확인 창으로 묻는다.
 */
export function useNoteSession(onOpened: (node: TreeNode) => void) {
  const [doc, setDoc] = useState<OpenDoc | null>(null);
  const [status, setStatus] = useState<SaveStatus | null>(null);
  const [toast, setToast] = useState<{ kind: ToastKind; id: number } | null>(null);
  const [confirm, setConfirm] = useState<{ request: ConfirmRequest; resolve: (ok: boolean) => void; id: number } | null>(
    null,
  );

  const showToast = useCallback((kind: ToastKind) => setToast({ kind, id: Date.now() }), []);
  const saverRef = useRef<Saver | null>(null);
  saverRef.current ??= createSaver(store, { onStatus: setStatus, onSaveFailed: () => showToast("save") });
  const saver = saverRef.current;

  const openCount = useRef(0);
  /** 노트 전환 요청의 차례. 뒤에 온 요청이 이긴다. */
  const navigation = useRef(0);
  const onOpenedRef = useRef(onOpened);
  onOpenedRef.current = onOpened;

  /** 떠 있는 확인 창의 요청(답을 기다리는 쪽). */
  const asking = useRef<{ id: number; resolve: (ok: boolean) => void } | null>(null);
  const confirmSeq = useRef(0);
  /** 창이 닫힌 뒤에 돌려줄 답들. 창이 닫히며 포커스를 되돌린 다음이어야 답을 받은 쪽이 포커스를 옮길 수 있다. */
  const answers = useRef<{ id: number; resolve: (ok: boolean) => void; ok: boolean }[]>([]);

  /**
   * 확인 창으로 묻는다. 앞의 확인 창이 아직 떠 있으면(예: 영구 삭제를 묻는 중에 창 닫기) 앞 요청은 취소(false)로 끝내고
   * 새 창으로 바꾼다. 앞 요청의 답도 앞 창이 닫힌 뒤에 돌려준다. 요청마다 새 창이라 처음 포커스(`취소`)도 다시 잡는다.
   */
  const ask = useCallback(
    (request: ConfirmRequest) =>
      new Promise<boolean>((resolve) => {
        if (asking.current) answers.current.push({ ...asking.current, ok: false });
        const id = ++confirmSeq.current;
        asking.current = { id, resolve };
        setConfirm({ request, resolve, id });
      }),
    [],
  );

  const answerConfirm = useCallback(
    (ok: boolean) => {
      if (!confirm) return;
      if (asking.current?.id === confirm.id) asking.current = null;
      answers.current.push({ id: confirm.id, resolve: confirm.resolve, ok });
      setConfirm(null);
    },
    [confirm],
  );

  useEffect(() => {
    // 닫힌 창의 답을 돌려준다(지금 떠 있는 창의 답은 아직 없다).
    const closed = answers.current.filter((a) => a.id !== confirm?.id);
    answers.current = answers.current.filter((a) => a.id === confirm?.id);
    for (const { resolve, ok } of closed) resolve(ok);
  }, [confirm]);

  /** 확인 창이 떠 있다. 앞 요청이 새 확인에 밀려 취소됐는지 가리는 데 쓴다(그때는 포커스를 옮기지 않는다). */
  const isAsking = useCallback(() => asking.current !== null, []);

  /**
   * 확인 창에서 `이동`을 고른 전환과 그때의 편집 상태. 그 전환이 끝날 때만 저장하지 못한 내용을 버린다.
   * 승인 뒤 새로 입력한 것이 있으면 그 내용은 승인받지 않았으므로 다시 묻는다.
   */
  const discardApproved = useRef<{ turn: number; version: number } | null>(null);

  /**
   * 지금 노트를 떠나도 되는지: 저장하고, 쓰기가 실패하면 확인 창으로 묻는다.
   * 이 전환에서 이미 `이동`을 골랐고 그 뒤 입력이 없으면 다시 묻지 않는다. 그사이 뒤에 다른 전환 요청이 왔으면 false.
   */
  const mayLeave = useCallback(
    async (turn: number) => {
      if (await saver.flush()) return turn === navigation.current;
      if (turn !== navigation.current) return false;
      const approved = discardApproved.current;
      if (approved?.turn !== turn || approved.version !== saver.version) {
        const version = saver.version;
        if (!(await ask({ kind: "move" }))) return false;
        discardApproved.current = { turn, version };
      }
      return turn === navigation.current;
    },
    [saver, ask],
  );

  /** 끝난 경로 바꾸기의 기록(순서대로, 지웠으면 `to`가 null). 노트를 읽거나 만드는 사이에 바뀐 경로를 맞추는 데 쓴다. */
  const relocations = useRef<{ entry: string; to: string | null }[]>([]);
  /** 진행 중인 경로 바꾸기·지우기. */
  const pendingChange = useRef<{ entry: string; done: Promise<void> } | null>(null);
  /** 지금 전환이 시작될 때까지 끝난 경로 바꾸기 수. */
  const turnStart = useRef({ turn: 0, relocations: 0 });

  /** 전환을 시작한다. 앞서 기다리던 전환은 무효가 된다. 떠나도 되면 이 전환의 차례 번호, 아니면 null. */
  const leaveCurrent = useCallback(async () => {
    const turn = ++navigation.current;
    turnStart.current = { turn, relocations: relocations.current.length };
    return (await mayLeave(turn)) ? turn : null;
  }, [mayLeave]);

  /**
   * 전환을 시작한 뒤 이 노트(또는 그 노트가 든 폴더)의 이름이 바뀌거나 옮겨졌으면 바뀐 경로의 노트.
   * 휴지통으로 지워졌으면 null(그 노트는 열지 않는다).
   */
  const relocated = useCallback((turn: number, node: TreeNode): TreeNode | null => {
    const since = turnStart.current.turn === turn ? turnStart.current.relocations : relocations.current.length;
    let path = node.path;
    for (const { entry, to } of relocations.current.slice(since)) {
      const next = remapPath(path, entry, to ?? entry);
      if (next === null) continue;
      if (to === null) return null;
      path = next;
    }
    return path === node.path ? node : noteNode(path);
  }, []);

  /**
   * 차례가 아직 이 전환이면 노트를 편집 영역에 연다. 읽기·만들기를 기다리는 동안 이전 노트에
   * 입력한 것이 있으면 바꾸기 직전에 한 번 더 저장한다. 저장하지 못한 내용은 여기서 노트를 바꿀 때 버려진다.
   */
  const switchTo = useCallback(
    async (turn: number, target: TreeNode, file: NoteFile, autoFocus: boolean, goto?: LineTarget) => {
      let node: TreeNode;
      for (;;) {
        if (!(await mayLeave(turn))) return false;
        // 읽거나 만드는 사이 이 노트의 경로가 바뀌었으면 바뀐 경로로 연다(옛 경로로 열어 옛 경로에 저장하지 않게).
        // 지워졌으면 열지 않는다.
        const moved = relocated(turn, target);
        if (!moved) return false;
        node = moved;
        const pending = pendingChange.current;
        if (!pending || remapPath(node.path, pending.entry, pending.entry) === null) break;
        // 진행 중인 바꾸기를 기다린 뒤에는 그사이 이전 노트에 입력했을 수 있으므로 다시 저장부터 한다.
        await pending.done;
      }
      // 마지막 저장 확인과 문서 교체 사이에는 기다림이 없다: 그 사이 입력이 들어와 버려지는 일이 없다.
      saver.open(node.path, file);
      setDoc({ node, content: file.content, key: ++openCount.current, autoFocus, goto });
      onOpenedRef.current(node);
      return true;
    },
    [saver, mayLeave, relocated],
  );

  /**
   * 노트를 연다. 읽지 못하면 지금 노트와 선택을 그대로 두고 토스트로 알린다.
   * 열었으면 `opened`, 이미 열린 노트라 다시 읽지 않았으면 `current`(갈 줄·포커스는 부른 쪽이 열린 편집기에 맡긴다),
   * 열지 못했거나 그만두었으면 null.
   */
  const requestOpen = useCallback(
    async (node: TreeNode, options: OpenOptions = {}): Promise<"opened" | "current" | null> => {
      if (node.path === saver.path) {
        // 열린 노트를 다시 고르면 기다리던 다른 전환은 취소한다.
        ++navigation.current;
        onOpenedRef.current(node);
        return "current";
      }
      const turn = await leaveCurrent();
      if (turn === null) return null;
      let target = node;
      let file: NoteFile;
      for (;;) {
        try {
          file = await store.readNote(target.path);
          break;
        } catch {
          if (turn !== navigation.current) return null;
          // 읽는 사이 이 노트(또는 든 폴더)의 이름이 바뀌거나 옮겨져 옛 경로를 읽지 못했으면, 바꾸기가 끝난 뒤 새 경로로 다시 읽는다.
          const pending = pendingChange.current;
          if (pending && remapPath(target.path, pending.entry, pending.entry) !== null) await pending.done;
          const moved = relocated(turn, node);
          if (turn !== navigation.current || !moved) return null;
          if (moved.path === target.path) {
            showToast("open");
            return null;
          }
          target = moved;
        }
      }
      return (await switchTo(turn, target, file, options.focus ?? false, options.goto)) ? "opened" : null;
    },
    [saver, leaveCurrent, switchTo, showToast, relocated],
  );

  /** 경로 바꾸기·지우기(`work`)를 진행 중으로 두고, 끝나면 기록에 남긴다(`to`가 null이면 지웠다). */
  const track = useCallback(async <T extends string | null>(entry: string, work: () => Promise<T>): Promise<T> => {
    const run = work().then((to) => {
      relocations.current.push({ entry, to });
      return to;
    });
    const pending = { entry, done: run.then(() => undefined, () => undefined) };
    pendingChange.current = pending;
    try {
      return await run;
    } finally {
      if (pendingChange.current === pending) pendingChange.current = null;
    }
  }, []);

  /**
   * 노트·폴더(`entry`)의 경로를 바꾸는 일을 하고 새 경로를 돌려준다.
   * 열린 노트가 그 안에 있으면 먼저 저장하고(실패하면 바꾸지 않고 `other` 오류), 바꾼 뒤 편집 영역은 그대로 둔 채
   * 열린 노트의 경로와 이름만 바꾼다. 열린 노트와 무관하면 저장을 건드리지 않는다.
   */
  const changePath = useCallback(
    (entry: string, change: () => Promise<string>) =>
      track(entry, async () => {
        const open = saver.path;
        if (open === null || remapPath(open, entry, entry) === null) return change();
        const result = await saver.relocate(entry, change);
        if (result.kind === "saveFailed") throw new StoreError("other", "저장하지 못해 경로를 바꾸지 않았다");
        const to = result.to;
        setDoc((d) => {
          const path = d && remapPath(d.node.path, entry, to);
          return !d || !path || path !== saver.path ? d : { ...d, node: noteNode(path) };
        });
        return to;
      }),
    [saver, track],
  );

  /**
   * 노트·폴더(`entry`)를 지우는 일(`remove`)을 한다. 열린 노트가 그 안에 있으면 먼저 저장하고(실패하면 지우지 않고 `other` 오류),
   * 지운 뒤 편집 영역을 닫고 상태 막대의 저장 상태를 비운다. 지우는 동안 입력한 내용은 버린다(story.md 범위 1).
   */
  const removePath = useCallback(
    (entry: string, remove: () => Promise<unknown>) =>
      track(entry, async () => {
        const open = saver.path;
        if (open === null || remapPath(open, entry, entry) === null) {
          await remove();
          return null;
        }
        if ((await saver.remove(entry, remove)) === "saveFailed") {
          throw new StoreError("other", "저장하지 못해 지우지 않았다");
        }
        if (saver.path === null) {
          setDoc((d) => (d && remapPath(d.node.path, entry, entry) !== null ? null : d));
          setStatus(null);
        }
        return null;
      }),
    [saver, track],
  );

  /**
   * 창을 닫기 전에 함께 마칠 다른 저장(설정 파일 쓰기). `flush`는 모두 마쳤으면 true이고 그동안 새 변경을 받지 않는다.
   * 닫지 않게 되면(취소) `stay`로 다시 받게 한다.
   */
  const closeFlushes = useRef(new Set<{ flush: () => Promise<boolean>; stay: () => void }>());
  const addCloseFlush = useCallback((flush: () => Promise<boolean>, stay: () => void) => {
    const entry = { flush, stay };
    closeFlushes.current.add(entry);
    return () => void closeFlushes.current.delete(entry);
  }, []);

  // 창을 닫을 때(빨간 버튼·⌘Q): 노트와 설정을 저장한 뒤 닫고, 하나라도 실패하면 묻는다.
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
      const win = getCurrentWindow();
      /** 진행 중인 닫기. 그동안 다시 온 닫기 요청은 이 닫기에 맡긴다(따로 닫지 않는다). */
      let closing = false;
      const off = await win.onCloseRequested(async (event) => {
        if (closing) {
          event.preventDefault();
          return;
        }
        closing = true;
        try {
          // 떠날 때 값을 확정하는 칸(설정의 숫자·글꼴)이 있으면 먼저 떠나 그 값도 함께 저장한다.
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          // 설정을 먼저 마치고 노트를 마지막에 저장한다: 설정을 기다리는 동안 입력한 글도 노트 저장에 들어간다.
          const flushes = [...closeFlushes.current];
          const others = await Promise.all(flushes.map(({ flush }) => flush()));
          const saved = await saver.flush();
          if (saved && others.every(Boolean)) return;
          event.preventDefault();
          // 저장하지 못했으면 묻고, 그래도 닫기를 고르면 닫는다.
          if (await ask({ kind: "close" })) await win.destroy();
          else for (const { stay } of flushes) stay();
        } finally {
          closing = false;
        }
      });
      if (disposed) off();
      else unlisten = off;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [saver, ask]);

  return {
    doc,
    status,
    toast,
    dismissToast: useCallback(() => setToast(null), []),
    confirm: confirm?.request ?? null,
    /** 확인 요청마다 바뀌는 값. 창을 요청마다 새로 만드는 데 쓴다. */
    confirmId: confirm?.id ?? 0,
    ask,
    isAsking,
    /** 기다리던 저장을 지금 한다(실패하면 `저장하지 못했습니다` 토스트를 띄우고 false). 확인 창으로 묻지 않는다. */
    flush: saver.flush,
    addCloseFlush,
    answerConfirm,
    edit: saver.edit,
    requestOpen,
    leaveCurrent,
    switchTo,
    changePath,
    removePath,
    showToast,
  };
}

function noteNode(path: string): TreeNode {
  const fileName = baseName(path);
  return { kind: "note", name: noteStem(fileName) ?? fileName, path };
}
