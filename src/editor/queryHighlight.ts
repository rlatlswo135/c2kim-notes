import { RangeSetBuilder } from "@codemirror/state";
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view";
import { findAll } from "../store/search";

const hit = Decoration.mark({ class: "cm-queryHit" });

/** 보이는 곳의 일치한 말. 검색창과 같은 규칙(`store/search.ts`)으로 찾는다. */
function hits(view: EditorView, needle: string): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = view.state.doc.lineAt(pos);
      for (const m of findAll(line.text, needle)) builder.add(line.from + m.from, line.from + m.to, hit);
      pos = line.to + 1;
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
