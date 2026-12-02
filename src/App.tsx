import { useCallback, useEffect, useState } from "react";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { StatusBar } from "./components/StatusBar";
import { Toast } from "./components/Toast";
import { Tree, type TreeLoad } from "./components/Tree";
import { Editor } from "./editor/Editor";
import { hasModKey, shortcutLabel } from "./platform";
import { useNoteSession } from "./session/useNoteSession";
import { store, type TreeNode } from "./store";

/** 좁은 창(48rem 미만)에서는 목록과 편집 영역을 한 번에 하나만 보여 준다. */
const narrowWindow = window.matchMedia("(max-width: 48rem)");

export default function App() {
  // 앱을 열면 늘 펴진 상태로 시작하고, 접힘 여부는 기억하지 않는다(story.md).
  const [sideOpen, setSideOpen] = useState(true);
  const toggleSide = useCallback(() => setSideOpen((open) => !open), []);

  const [tree, setTree] = useState<TreeLoad>({ status: "loading" });
  // 처음에는 최상위만 보이고 폴더는 모두 접혀 있다. 펼침 상태는 기억하지 않는다.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);

  // 노트는 열기에 성공했을 때만 선택된다(읽지 못하면 선택을 그대로 둔다).
  const session = useNoteSession(
    useCallback((node: TreeNode) => {
      setSelected(node.path);
      // 좁은 창에서 노트를 고르면 목록을 접어 그 노트를 보여 준다(design.md).
      if (narrowWindow.matches) setSideOpen(false);
    }, []),
  );
  const { doc } = session;

  useEffect(() => {
    store.listTree().then(
      (nodes) => setTree({ status: "ready", nodes }),
      () => setTree({ status: "error" }),
    );
  }, []);

  const setFolderExpanded = useCallback((path: string, open: boolean) => {
    setExpanded((prev) => {
      if (prev.has(path) === open) return prev;
      const next = new Set(prev);
      if (open) next.add(path);
      else next.delete(path);
      return next;
    });
  }, []);

  const { requestOpen } = session;
  const activate = useCallback(
    (node: TreeNode) => {
      if (node.kind === "folder") {
        // 폴더 클릭은 저장과 무관하게 선택과 펼침/접힘만 바꾼다.
        setSelected(node.path);
        setFolderExpanded(node.path, !expanded.has(node.path));
      } else {
        void requestOpen(node);
      }
    },
    [expanded, setFolderExpanded, requestOpen],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // 한글 입력 중에는 e.key가 ₩로 오므로 물리 키(e.code)도 본다.
      if (hasModKey(e) && !e.shiftKey && !e.altKey && (e.key === "\\" || e.code === "Backslash")) {
        e.preventDefault();
        toggleSide();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleSide]);

  return (
    <div className="app" data-side={sideOpen ? "open" : "closed"}>
      <h1 className="visually-hidden">C2Kim Notes</h1>
      <aside className="side">
        <div className="side-head">
          <button type="button" className="btn btn--primary btn--block">
            <span>새 노트</span>
            <kbd>{shortcutLabel("N")}</kbd>
          </button>
        </div>
        <Tree
          load={tree}
          expanded={expanded}
          selected={selected}
          openNote={doc?.node.path ?? null}
          onActivate={activate}
          onSetExpanded={setFolderExpanded}
        />
      </aside>
      <main className="page">
        {doc && (
          <Editor
            docKey={String(doc.key)}
            initialContent={doc.content}
            autoFocus={doc.autoFocus}
            label={`${doc.node.name} 본문`}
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
      <StatusBar
        sideOpen={sideOpen}
        onToggleSide={toggleSide}
        notePath={doc?.node.path ?? null}
        noteName={doc?.node.name ?? null}
        saveStatus={session.status}
      />
      {session.toast && <Toast kind={session.toast.kind} id={session.toast.id} onClose={session.dismissToast} />}
      {session.confirm && <ConfirmDialog kind={session.confirm} onResult={session.answerConfirm} />}
    </div>
  );
}
