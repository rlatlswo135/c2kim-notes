import { useCallback, useEffect, useRef, useState } from "react";
import type { SaveStatus } from "../components/StatusBar";
import { store, type NoteFile, type TreeNode } from "../store";
import { createSaver, type Saver } from "./saver";

export type ToastKind = "save" | "open" | "create";
export type ConfirmKind = "move" | "close";

export interface OpenDoc {
  node: TreeNode;
  content: string;
  /** 열 때마다 새 값. 편집기는 이 값이 바뀌면 문서를 갈아 끼운다. */
  key: number;
  autoFocus: boolean;
}

/**
 * 열린 노트와 그 자동 저장(saver.ts), 저장 실패 토스트, 버릴지 묻는 확인 창.
 * 다른 노트로 바꾸거나 창을 닫을 때 먼저 저장하고, 실패하면 확인 창으로 묻는다.
 */
export function useNoteSession(onOpened: (node: TreeNode) => void) {
  const [doc, setDoc] = useState<OpenDoc | null>(null);
  const [status, setStatus] = useState<SaveStatus | null>(null);
  const [toast, setToast] = useState<{ kind: ToastKind; id: number } | null>(null);
  const [confirm, setConfirm] = useState<{ kind: ConfirmKind; resolve: (ok: boolean) => void } | null>(null);

  const showToast = useCallback((kind: ToastKind) => setToast({ kind, id: Date.now() }), []);
  const saverRef = useRef<Saver | null>(null);
  saverRef.current ??= createSaver(store, { onStatus: setStatus, onSaveFailed: () => showToast("save") });
  const saver = saverRef.current;

  const openCount = useRef(0);
  /** 노트 전환 요청의 차례. 뒤에 온 요청이 이긴다. */
  const navigation = useRef(0);
  const onOpenedRef = useRef(onOpened);
  onOpenedRef.current = onOpened;

  const ask = useCallback(
    (kind: ConfirmKind) => new Promise<boolean>((resolve) => setConfirm({ kind, resolve })),
    [],
  );

  const answerConfirm = useCallback(
    (ok: boolean) => {
      confirm?.resolve(ok);
      setConfirm(null);
    },
    [confirm],
  );

  /**
   * 지금 노트를 떠나도 되는지: 저장에 실패하면 확인 창으로 묻는다.
   * 뒤에 다른 전환 요청이 오면 false(그 요청에 맡긴다).
   */
  const leaveCurrent = useCallback(async () => {
    const turn = ++navigation.current;
    const ok = (await saver.flush()) || (turn === navigation.current && (await ask("move")));
    return ok && turn === navigation.current;
  }, [saver, ask]);

  /** 읽은 노트를 편집 영역에 연다. */
  const show = useCallback(
    (node: TreeNode, file: NoteFile, autoFocus: boolean) => {
      saver.open(node.path, file);
      setDoc({ node, content: file.content, key: ++openCount.current, autoFocus });
      onOpenedRef.current(node);
    },
    [saver],
  );

  /** 노트를 연다. 읽지 못하면 지금 노트와 선택을 그대로 두고 토스트로 알린다. */
  const requestOpen = useCallback(
    async (node: TreeNode) => {
      if (node.path === saver.path) {
        onOpenedRef.current(node);
        return;
      }
      if (!(await leaveCurrent())) return;
      const turn = navigation.current;
      let file: NoteFile;
      try {
        file = await store.readNote(node.path);
      } catch {
        if (turn === navigation.current) showToast("open");
        return;
      }
      if (turn === navigation.current) show(node, file, false);
    },
    [saver, leaveCurrent, show, showToast],
  );

  // 창을 닫을 때(빨간 버튼·⌘Q): 저장한 뒤 닫고, 실패하면 묻는다.
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
      const win = getCurrentWindow();
      const off = await win.onCloseRequested(async (event) => {
        if (await saver.flush()) return;
        event.preventDefault();
        if (await ask("close")) await win.destroy();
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
    confirm: confirm?.kind ?? null,
    answerConfirm,
    edit: saver.edit,
    requestOpen,
    leaveCurrent,
    show,
    showToast,
  };
}
