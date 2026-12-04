import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { Compartment, EditorState } from "@codemirror/state";
import { drawSelection, EditorView, keymap } from "@codemirror/view";
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { linkClick } from "./links";
import { livePreview } from "./livePreview";

interface Props {
  initialContent: string;
  /** 새 노트처럼 열자마자 입력할 때만 포커스를 준다. */
  autoFocus: boolean;
  label: string;
  /** 입력을 받지 않는다(연결 해제처럼 마지막 저장 뒤에 노트가 닫히는 동안). */
  readOnly: boolean;
  /** 설정으로 글자 크기·글꼴·줄간격 등이 바뀌면 달라지는 값. 바뀌면 글자 자리를 다시 잰다. */
  layoutKey: string;
  /** 밖에서 편집 영역에 포커스를 돌려줄 때 쓴다(설정 창을 닫을 때). 커서 자리는 그대로다. */
  focusRef: RefObject<(() => void) | null>;
  onChange: (content: string) => void;
}

/**
 * CodeMirror 6 편집 영역. 원문 텍스트가 곧 문서이고 꾸밈만 얹는다.
 * 노트 하나에 편집기 하나다: 다른 노트는 새로 만든 편집기로 연다(App이 `key`로 갈아 끼운다).
 * 문서를 같은 편집기에 갈아 끼우면 헤딩처럼 높이가 다른 줄을 다시 재지 않아 첫 클릭이 다른 줄로 가는 일이 있었다.
 */
export function Editor({ initialContent, autoFocus, label, readOnly, layoutKey, focusRef, onChange }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const viewRef = useRef<EditorView | null>(null);
  const labelRef = useRef(new Compartment());
  const readOnlyRef = useRef(new Compartment());

  useEffect(() => {
    const view = new EditorView({
      parent: hostRef.current!,
      state: EditorState.create({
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
          labelRef.current.of(EditorView.contentAttributes.of({ "aria-label": label })),
          readOnlyRef.current.of(EditorState.readOnly.of(readOnly)),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString());
          }),
        ],
      }),
    });
    viewRef.current = view;
    focusRef.current = () => view.focus();
    if (autoFocus) view.focus();
    // 줄 높이는 그려진 뒤와 글꼴을 다 읽은 뒤에 다시 잰다.
    const remeasure = () => view.requestMeasure();
    const frame = requestAnimationFrame(remeasure);
    document.fonts?.addEventListener("loadingdone", remeasure);
    return () => {
      cancelAnimationFrame(frame);
      document.fonts?.removeEventListener("loadingdone", remeasure);
      viewRef.current = null;
      focusRef.current = null;
      view.destroy();
    };
    // 편집기는 노트를 열 때 한 번 만든다. 내용 변화는 편집기 안에 있다.
  }, []);

  // 열린 노트의 이름이 바뀌어도 편집기는 그대로 두고 접근성 이름만 바꾼다.
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: labelRef.current.reconfigure(EditorView.contentAttributes.of({ "aria-label": label })),
    });
  }, [label]);

  // 설정이 바뀐 뒤에도 줄 높이를 다시 재야 클릭이 엉뚱한 줄로 가지 않는다(글꼴을 다 읽은 뒤와 같은 처리).
  useEffect(() => {
    viewRef.current?.requestMeasure();
  }, [layoutKey]);

  // 그려지기 전에 바꿔, 읽기 전용이 된 뒤에는 입력이 한 글자도 들어오지 않게 한다.
  useLayoutEffect(() => {
    viewRef.current?.dispatch({ effects: readOnlyRef.current.reconfigure(EditorState.readOnly.of(readOnly)) });
  }, [readOnly]);

  return <div className="editor-host" ref={hostRef} />;
}
