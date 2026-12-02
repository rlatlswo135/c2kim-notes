import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { drawSelection, EditorView, keymap } from "@codemirror/view";
import { useEffect, useRef } from "react";
import { linkClick } from "./links";
import { livePreview } from "./livePreview";

interface Props {
  /** 열린 노트의 경로. 바뀌면 새 문서로 갈아 끼운다(되돌리기 기록도 새로). */
  docKey: string;
  initialContent: string;
  /** 새 노트처럼 열자마자 입력할 때만 포커스를 준다. */
  autoFocus: boolean;
  label: string;
  onChange: (content: string) => void;
}

/** CodeMirror 6 편집 영역. 원문 텍스트가 곧 문서이고 꾸밈만 얹는다. */
export function Editor({ docKey, initialContent, autoFocus, label, onChange }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    const view = new EditorView({ parent: hostRef.current! });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    const view = viewRef.current!;
    view.setState(
      EditorState.create({
        doc: initialContent,
        // 노트를 열면 커서는 문서 맨 앞(story.md).
        selection: { anchor: 0 },
        extensions: [
          history(),
          drawSelection(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          markdown({ base: markdownLanguage }),
          livePreview,
          linkClick,
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ "aria-label": label }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString());
          }),
        ],
      }),
    );
    view.scrollDOM.scrollTop = 0;
    if (autoFocus) view.focus();
    // docKey가 바뀔 때만 문서를 갈아 끼운다. 같은 노트의 내용 변화는 편집기 안에 있다.
  }, [docKey]);

  return <div className="editor-host" ref={hostRef} />;
}
