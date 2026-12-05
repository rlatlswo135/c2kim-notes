import { useEffect, useRef, useState } from "react";
import { TEXT_SECTIONS, type SettingItem } from "../../settings/schema";
import type { SettingsController } from "../../settings/useSettings";
import { SettingRow, useShownColors } from "./SettingRow";

const ALL = TEXT_SECTIONS.flatMap((s) => s.items);

interface Props {
  look: SettingsController;
  disabled: boolean;
  /** 테마나 값이 바뀌면 달라지는 값(보이는 색을 다시 읽는다). */
  layoutKey: string;
}

/**
 * `글` 묶음: 구역 다섯(본문·헤딩·코드·인용·링크·표·콜아웃)이 한 칸에 이어진다. 위쪽에 붙은 건너뛰기 줄은 지금 보이는 구역을 표시하고,
 * 누르면 그 구역 제목이 건너뛰기 줄 바로 아래에 오도록 스크롤한 뒤 구역의 첫 입력으로 포커스를 옮긴다.
 */
export function TextPane({ look, disabled, layoutKey }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const headings = useRef(new Map<string, HTMLHeadingElement>());
  const [current, setCurrent] = useState(TEXT_SECTIONS[0].id);
  /** 건너뛰기로 간 구역. 사용자가 직접 스크롤하기 전까지는 스크롤이 끝에 닿아도 이 구역을 표시한다. */
  const jumped = useRef<string | null>(null);
  const shown = useShownColors(host, ALL, layoutKey);

  useEffect(() => {
    const scroller = host.current?.closest<HTMLElement>(".set-body");
    if (!scroller) return;
    const onScroll = () => {
      if (jumped.current) return;
      // 구역 제목이 건너뛰기 줄 바로 아래(스크롤 여백 자리)에 닿으면 그 구역이다.
      const line = scroller.getBoundingClientRect().top + (parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0) + 2;
      let at = TEXT_SECTIONS[0].id;
      for (const { id } of TEXT_SECTIONS) {
        const h = headings.current.get(id);
        if (h && h.getBoundingClientRect().top <= line) at = id;
      }
      // 끝까지 내리면 마지막 구역(짧아서 위로 올라오지 못하는 구역)을 표시한다.
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1) at = TEXT_SECTIONS[TEXT_SECTIONS.length - 1].id;
      setCurrent(at);
    };
    const userScroll = () => {
      jumped.current = null;
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) scroller.addEventListener(type, userScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) scroller.removeEventListener(type, userScroll);
    };
  }, []);

  function jumpTo(id: string) {
    const heading = headings.current.get(id);
    if (!heading) return;
    jumped.current = id;
    heading.scrollIntoView({ block: "start" });
    setCurrent(id);
    heading.nextElementSibling?.querySelector<HTMLElement>("input, select")?.focus({ preventScroll: true });
  }

  return (
    <div ref={host}>
      <div className="set-h">
        <h2>글</h2>
      </div>
      <div className="set-jump" role="group" aria-label="구역으로 건너뛰기">
        {TEXT_SECTIONS.map(({ id, title }) => (
          <button key={id} type="button" className="link-btn" aria-current={id === current || undefined} onClick={() => jumpTo(id)}>
            {title}
          </button>
        ))}
      </div>
      {TEXT_SECTIONS.map(({ id, title, items }) => (
        <section key={id} aria-labelledby={`set-sec-${id}`}>
          <h3
            className="set-sec"
            id={`set-sec-${id}`}
            ref={(el) => {
              if (el) headings.current.set(id, el);
              else headings.current.delete(id);
            }}
          >
            {title}
          </h3>
          <SettingRows look={look} items={items} section={title} shown={shown} disabled={disabled} />
        </section>
      ))}
    </div>
  );
}

/** 항목 줄 목록. 화면 낭독 이름은 구역 이름을 붙인다(`본문 글꼴`, `헤딩 글꼴`). */
export function SettingRows({
  look,
  items,
  section,
  shown,
  disabled,
}: {
  look: SettingsController;
  items: SettingItem[];
  section: string | null;
  shown: Record<string, string | null>;
  disabled: boolean;
}) {
  const { overrides } = look.settings;
  const { themeValues } = look.appearance;
  return (
    <ul className="set-rows">
      {items.map((item) => (
        <SettingRow
          key={item.key}
          item={item}
          name={section ? `${section} ${item.label}` : item.label}
          value={overrides[item.key] ?? themeValues[item.key]}
          overridden={item.key in overrides}
          shownColor={shown[item.key] ?? null}
          disabled={disabled}
          onChange={(value) => look.setOverride(item.key, value)}
        />
      ))}
    </ul>
  );
}
