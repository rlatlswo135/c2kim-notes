import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { Compartment, EditorState } from "@codemirror/state";
import { drawSelection, EditorView, keymap } from "@codemirror/view";
import { useEffect, useRef, useState, type RefObject } from "react";
import { FindBar } from "../components/FindBar";
import { SlashMenu } from "../components/SlashMenu";
import { findAll, searchNeedle } from "../store/search";
import { diagramKeys, diagramRenderer, themeChanged } from "./diagram";
import { closeFind, currentMatch, findField, setFind, stepFind } from "./find";
import { foldField, foldKeys } from "./fold";
import { footnotes } from "./footnote";
import { imageKeys, imageLoader, imageSource, type ImageSource } from "./image";
import { imageInserting } from "./imageInsert";
import { linkClick } from "./links";
import { livePreview } from "./livePreview";
import { mathKeys, mathSupport } from "./math";
import { outlineReporter, type OutlineStore } from "./outline";
import { queryHighlight } from "./queryHighlight";
import { slashField, slashMenu, type SlashState } from "./slash";
import { tableKeys } from "./table";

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
  /** 헤딩 줄(`from`은 줄의 맨 앞)이 편집 영역의 위쪽에 보이게 가서 커서를 그 줄의 맨 앞에 두고 포커스를 준다. */
  goToHeading: (from: number) => void;
  /** 찾기 막대를 열고(열려 있으면 그대로) 입력 칸의 글자를 모두 선택한다. 글자를 선택해 두었으면 그 글자로 찾는다. */
  openFind: () => void;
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
  /** 이 노트의 목차(헤딩과 지금 위치)를 쓰는 곳. 편집기가 닫히면 비운다. */
  outline: OutlineStore;
  /** 본문의 그림을 읽고 넣는 곳. 열 때의 값을 쓴다. */
  images: ImageSource;
  onChange: (content: string) => void;
}

/**
 * CodeMirror 6 편집 영역. 원문 텍스트가 곧 문서이고 꾸밈만 얹는다.
 * 노트 하나에 편집기 하나다: 다른 노트는 새로 만든 편집기로 연다(App이 `key`로 갈아 끼운다).
 * 문서를 같은 편집기에 갈아 끼우면 헤딩처럼 높이가 다른 줄을 다시 재지 않아 첫 클릭이 다른 줄로 가는 일이 있었다.
 */
export function Editor({ initialContent, autoFocus, label, layoutKey, goto, highlight, handleRef, outline, images, onChange }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const viewRef = useRef<EditorView | null>(null);
  const labelRef = useRef(new Compartment());
  const highlightRef = useRef(new Compartment());
  /** 찾기 막대. 노트마다 새 편집기라 다른 노트를 열면 함께 닫힌다. */
  const [findOpen, setFindOpen] = useState(false);
  const [findValue, setFindValue] = useState("");
  const [findCount, setFindCount] = useState({ current: 0, total: 0 });
  const findInput = useRef<HTMLInputElement>(null);
  /** 다시 열 때 앞에 찾던 말을 그대로 쓴다. */
  const findValueRef = useRef(findValue);
  findValueRef.current = findValue;
  /** 떠 있는 슬래시 메뉴의 상태(editor/slash.ts). 닫혀 있으면 null. */
  const [slash, setSlash] = useState<SlashState | null>(null);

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
          // 접힌 내용과 가려진 닫는 줄은 화살표로 건너뛰고, 위 줄의 ↓는 가려진 여는 줄에 놓는다(표·그림 키보다 먼저).
          foldKeys,
          // 위아래 줄에서 표로 들어오는 ↑·↓는 기본 이동보다 먼저 본다.
          tableKeys,
          // 커서가 없어 가려진 그림 줄에도 ↑·↓로 들어간다.
          imageKeys,
          // 그림으로 가려진 수식 블록·다이어그램에도 ↑·↓로 들어간다.
          mathKeys,
          diagramKeys,
          // ⌘⇧\는 목차 여닫기다: 기본 키 묶음의 '짝 괄호로 커서 옮기기'를 뺀다(story.md).
          keymap.of([...defaultKeymap.filter((b) => b.key !== "Shift-Mod-\\"), ...historyKeymap]),
          markdown({ base: markdownLanguage }),
          // 접는 글의 여닫은 상태(보기 상태). 꾸밈(livePreview)이 읽는다.
          foldField,
          // 글 안 수식과 수식 블록(꾸밈이 읽는다), 고치는 동안의 마지막 그림. 접는 글의 내용 안인지를 읽으므로 접는 글 다음에 둔다.
          mathSupport,
          // 각주의 참조·설명 줄·번호(꾸밈이 읽는다), ⌘+클릭으로 오가기, 미리 보기.
          footnotes,
          slashMenu,
          livePreview,
          imageSource.of(images),
          imageLoader,
          // 다이어그램을 처음 그릴 때 Mermaid를 읽고, 블록마다 그림을 기억한다.
          diagramRenderer,
          imageInserting,
          linkClick,
          EditorView.lineWrapping,
          labelRef.current.of(EditorView.contentAttributes.of({ "aria-label": label })),
          highlightRef.current.of(highlight ? queryHighlight(highlight) : []),
          findField,
          outlineReporter(outline),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString());
            const menu = update.state.field(slashField);
            if (menu !== update.startState.field(slashField)) setSlash(menu);
            const find = update.state.field(findField);
            if (find !== update.startState.field(findField)) {
              setFindCount({ current: find ? find.current + 1 : 0, total: find?.matches.length ?? 0 });
            }
          }),
        ],
      }),
    });
    viewRef.current = view;
    handleRef.current = {
      focus: () => view.focus(),
      goToLine: (target) => goToLine(view, target),
      goToHeading: (from) => {
        view.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: "start", yMargin: 16 }) });
        view.focus();
      },
      openFind: () => {
        const { from, to, head } = view.state.selection.main;
        const picked = view.state.sliceDoc(from, to).split("\n")[0];
        const value = picked.trim() ? picked : findValueRef.current;
        if (!view.state.field(findField)) {
          // 처음 열 때만 커서 자리가 기준이다. 열린 뒤에는 본문을 고치며 옮겨진 상태의 기준을 쓴다.
          setFindValue(value);
          find(view, value, head);
        } else if (picked.trim()) {
          setFindValue(value);
          find(view, value);
        }
        setFindOpen(true);
        requestAnimationFrame(() => {
          findInput.current?.focus();
          findInput.current?.select();
        });
      },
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
      outline.set(null);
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

  // 찾기 막대가 떠 있으면 검색창의 표시는 숨긴다(두 표시가 겹치면 지금 것을 알아볼 수 없다).
  const queryShown = findOpen ? "" : highlight;
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: highlightRef.current.reconfigure(queryShown ? queryHighlight(queryShown) : []),
    });
  }, [queryShown]);

  /**
   * 찾을 말을 바꾸고 지금 것이 보이는 자리로 간다. 지금 것은 기준 자리(`origin`, 없으면 열린 막대의 기준)에서 아래로
   * 처음 만나는 일치다. 막대를 열 때 커서가 있던 자리가 기준이고, 본문을 고치면 상태 안에서 함께 옮겨진다.
   */
  function find(view: EditorView, value: string, origin = view.state.field(findField)?.origin ?? 0) {
    view.dispatch({ effects: setFind.of({ needle: searchNeedle(value), origin }) });
    showCurrent(view);
  }

  function step(dir: 1 | -1) {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: stepFind.of(dir) });
    showCurrent(view);
  }

  /** Esc·`닫기`: 막대를 닫고 커서를 지금 일치한 곳에 두며 포커스를 편집기로 돌려준다. */
  function close() {
    const view = viewRef.current;
    setFindOpen(false);
    if (!view) return;
    const now = currentMatch(view.state);
    view.dispatch({ effects: closeFind.of(null), selection: now ? { anchor: now.from } : undefined, scrollIntoView: !!now });
    view.focus();
  }

  // 설정이 바뀐 뒤에도 줄 높이를 다시 재야 클릭이 엉뚱한 줄로 가지 않는다(글꼴을 다 읽은 뒤와 같은 처리).
  // 다이어그램은 그릴 때 색·글꼴이 굳으므로 값이 바뀌었을 때 다시 그리게 알린다(S012. 열 때는 처음 그리는 색이 곧 지금 색이다).
  const drawnLayout = useRef(layoutKey);
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.requestMeasure();
    if (drawnLayout.current === layoutKey) return;
    drawnLayout.current = layoutKey;
    view.dispatch({ effects: themeChanged.of(null) });
  }, [layoutKey]);

  return (
    <>
      {findOpen && (
        <FindBar
          value={findValue}
          onChange={(value) => {
            setFindValue(value);
            if (viewRef.current) find(viewRef.current, value);
          }}
          inputRef={findInput}
          count={findCount}
          onStep={step}
          onClose={close}
        />
      )}
      <div className="editor-host" ref={hostRef} />
      {slash && viewRef.current && <SlashMenu view={viewRef.current} slash={slash} />}
    </>
  );
}

/** 찾기의 지금 것이 보이는 자리로 간다(커서는 옮기지 않는다). */
function showCurrent(view: EditorView) {
  const now = currentMatch(view.state);
  if (now) view.dispatch({ effects: EditorView.scrollIntoView(now.from, { y: "nearest" }) });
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
