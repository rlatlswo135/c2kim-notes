import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { Compartment, EditorState } from "@codemirror/state";
import { drawSelection, EditorView, keymap } from "@codemirror/view";
import { useEffect, useRef, type RefObject } from "react";
import { findAll } from "../store/search";
import { linkClick } from "./links";
import { livePreview } from "./livePreview";
import { queryHighlight } from "./queryHighlight";

/** 줄로 가기: `line`(1부터) 안에서 `needle`(searchNeedle의 결과)이 처음 든 자리, 없으면 그 줄의 맨 앞. */
export interface LineTarget {
  line: number;
  needle: string;
}

/** 밖에서 편집기를 움직이는 통로. 노트마다 새 편집기라 열린 노트의 것만 들어 있다. */
export interface EditorHandle {
  /** 포커스를 돌려준다. 커서 자리는 그대로다. */
  focus: () => void;
  /** 그 줄이 보이는 자리로 가서 커서를 놓고 포커스를 준다. */
  goToLine: (target: LineTarget) => void;
}

interface Props {
  initialContent: string;
  /** 새 노트처럼 열자마자 입력할 때만 포커스를 준다. */
  autoFocus: boolean;
  label: string;
  /** 설정으로 글자 크기·글꼴·줄간격 등이 바뀌면 달라지는 값. 바뀌면 글자 자리를 다시 잰다. */
  layoutKey: string;
  /** 열자마자 갈 자리(검색 결과의 줄). 없으면 커서는 문서 맨 앞이다. */
  goto?: LineTarget;
  /** 검색창의 검색어(searchNeedle의 결과). 비어 있지 않으면 본문에서 그 말을 모두 옅게 표시한다. */
  highlight: string;
  handleRef: RefObject<EditorHandle | null>;
  onChange: (content: string) => void;
}

/**
 * CodeMirror 6 편집 영역. 원문 텍스트가 곧 문서이고 꾸밈만 얹는다.
 * 노트 하나에 편집기 하나다: 다른 노트는 새로 만든 편집기로 연다(App이 `key`로 갈아 끼운다).
 * 문서를 같은 편집기에 갈아 끼우면 헤딩처럼 높이가 다른 줄을 다시 재지 않아 첫 클릭이 다른 줄로 가는 일이 있었다.
 */
export function Editor({ initialContent, autoFocus, label, layoutKey, goto, highlight, handleRef, onChange }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const viewRef = useRef<EditorView | null>(null);
  const labelRef = useRef(new Compartment());
  const highlightRef = useRef(new Compartment());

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
          highlightRef.current.of(highlight ? queryHighlight(highlight) : []),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString());
          }),
        ],
      }),
    });
    viewRef.current = view;
    handleRef.current = {
      focus: () => view.focus(),
      goToLine: (target) => goToLine(view, target),
    };
    if (goto) goToLine(view, goto);
    else if (autoFocus) view.focus();
    // 줄 높이는 그려진 뒤와 글꼴을 다 읽은 뒤에 다시 잰다.
    const remeasure = () => view.requestMeasure();
    const frame = requestAnimationFrame(remeasure);
    document.fonts?.addEventListener("loadingdone", remeasure);
    return () => {
      cancelAnimationFrame(frame);
      document.fonts?.removeEventListener("loadingdone", remeasure);
      viewRef.current = null;
      handleRef.current = null;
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

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: highlightRef.current.reconfigure(highlight ? queryHighlight(highlight) : []),
    });
  }, [highlight]);

  // 설정이 바뀐 뒤에도 줄 높이를 다시 재야 클릭이 엉뚱한 줄로 가지 않는다(글꼴을 다 읽은 뒤와 같은 처리).
  useEffect(() => {
    viewRef.current?.requestMeasure();
  }, [layoutKey]);

  return <div className="editor-host" ref={hostRef} />;
}

/**
 * 그 줄이 화면 가운데쯤 보이게 가서 커서를 그 줄의 일치한 말 앞에 놓고 포커스를 준다.
 * 본문이 바뀌어 그 줄에 그 말이 없으면 줄의 맨 앞, 줄이 없어졌으면 문서 끝.
 */
function goToLine(view: EditorView, { line, needle }: LineTarget) {
  const doc = view.state.doc;
  let pos = doc.length;
  if (line <= doc.lines) {
    const at = doc.line(line);
    pos = at.from + (findAll(at.text, needle)[0]?.from ?? 0);
  }
  view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
  view.focus();
}
