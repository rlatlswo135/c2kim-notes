import { useCallback, useEffect, useState } from "react";
import { StatusBar } from "./components/StatusBar";
import { Tree, type TreeLoad } from "./components/Tree";
import { Editor } from "./editor/Editor";
import { hasModKey, shortcutLabel } from "./platform";
import { store, type TreeNode } from "./store";

export default function App() {
  // 앱을 열면 늘 펴진 상태로 시작하고, 접힘 여부는 기억하지 않는다(story.md).
  const [sideOpen, setSideOpen] = useState(true);
  const toggleSide = useCallback(() => setSideOpen((open) => !open), []);

  const [tree, setTree] = useState<TreeLoad>({ status: "loading" });
  // 처음에는 최상위만 보이고 폴더는 모두 접혀 있다. 펼침 상태는 기억하지 않는다.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [openNote, setOpenNote] = useState<TreeNode | null>(null);
  const [content, setContent] = useState("");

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

  const activate = useCallback(
    (node: TreeNode) => {
      setSelected(node.path);
      if (node.kind === "folder") setFolderExpanded(node.path, !expanded.has(node.path));
      else
        store.readNote(node.path).then((file) => {
          setContent(file.content);
          setOpenNote(node);
        });
    },
    [expanded, setFolderExpanded],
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
          openNote={openNote?.path ?? null}
          onActivate={activate}
          onSetExpanded={setFolderExpanded}
        />
      </aside>
      <main className="page">
        {openNote && (
          <Editor
            docKey={openNote.path}
            initialContent={content}
            autoFocus={false}
            label={`${openNote.name} 본문`}
            onChange={setContent}
          />
        )}
        {tree.status === "ready" && !openNote && (
          <div className="empty">
            <h2>노트를 선택하세요</h2>
            <p>목록에서 노트를 고르거나 새 노트를 만드세요.</p>
          </div>
        )}
      </main>
      <StatusBar
        sideOpen={sideOpen}
        onToggleSide={toggleSide}
        notePath={openNote?.path ?? null}
        noteName={openNote?.name ?? null}
        saveStatus={openNote ? "saved" : null}
      />
    </div>
  );
}
