import { RangeSetBuilder } from "@codemirror/state";
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view";
import { findAll } from "../store/search";

const hit = Decoration.mark({ class: "cm-queryHit" });

/**
 * 보이는 곳의 일치한 말. 검색창과 같은 규칙(`store/search.ts`)으로 찾는다.
 * 줄 안의 원문 일부가 숨겨지면(긴 링크 주소 등) 보이는 범위 둘이 같은 줄을 가리킬 수 있다: 줄마다 한 번만 본다.
 */
function hits(view: EditorView, needle: string): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  let lastLine = 0;
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = view.state.doc.lineAt(pos);
      pos = line.to + 1;
      if (line.number <= lastLine) continue;
      lastLine = line.number;
      for (const m of findAll(line.text, needle)) builder.add(line.from + m.from, line.from + m.to, hit);
    }
  }
  return builder.finish();
}

/** 검색창에 검색어(`needle`, searchNeedle의 결과)가 있는 동안 열린 노트의 본문에서 그 말을 모두 옅게 표시한다. */
export function queryHighlight(needle: string) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = hits(view, needle);
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged) this.decorations = hits(update.view, needle);
      }
    },
    { decorations: (v) => v.decorations },
  );
}
