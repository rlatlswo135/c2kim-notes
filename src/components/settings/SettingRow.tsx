import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { colorHex } from "../../settings/colors";
import { type SettingItem, type SettingValue, type Weight } from "../../settings/schema";

interface Props {
  item: SettingItem;
  /** 화면 낭독용 이름(구역 이름을 붙인 것). */
  name: string;
  /** 지금 걸린 값: 덮어쓴 값, 없으면 테마의 값. 둘 다 없으면 undefined(테마의 기본값). */
  value: SettingValue | undefined;
  /** 덮어쓴 값이 있다: `기본값으로`가 보인다. */
  overridden: boolean;
  /** 지금 보이는 색(`#rrggbb`). 색 항목만. */
  shownColor: string | null;
  disabled: boolean;
  /** null이면 덮어쓴 값을 지운다(테마의 값으로). */
  onChange: (value: SettingValue | null) => void;
}

/**
 * 항목 한 줄: 왼쪽에 이름, 오른쪽에 (덮어썼으면 `기본값으로`) + 입력. 입력의 높이는 모두 32px이고 단위 칸이 있어 줄마다 자리가 같다.
 * 숫자·글꼴은 Enter나 칸을 떠날 때, 색 글자는 CSS 색으로 읽히는 순간마다, 색 상자·굵기는 고르는 즉시 적용한다.
 */
export function SettingRow({ item, name, value, overridden, shownColor, disabled, onChange }: Props) {
  const inputRef = useRef<HTMLInputElement | HTMLSelectElement | null>(null);
  let control: ReactNode;
  switch (item.type) {
    case "number":
      control = (
        <NumberInput item={item} name={name} value={Number(value ?? item.fallback)} disabled={disabled} inputRef={inputRef} onChange={onChange} />
      );
      break;
    case "color":
    case "followColor":
      control = (
        <ColorInput
          name={name}
          value={value === undefined ? null : String(value)}
          shown={shownColor}
          follows={item.type === "followColor" ? item.follows : null}
          disabled={disabled}
          inputRef={inputRef}
          onChange={onChange}
        />
      );
      break;
    case "font":
      control = (
        <FontInput name={name} value={value === undefined ? "" : String(value)} hint={item.hint} disabled={disabled} inputRef={inputRef} onChange={onChange} />
      );
      break;
    case "weight":
      control = (
        <>
          <select
            ref={(el) => {
              inputRef.current = el;
            }}
            className="select"
            aria-label={name}
            value={String(value ?? item.fallback)}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value as Weight)}
          >
            <option value="normal">보통</option>
            <option value="medium">중간</option>
            <option value="bold">굵게</option>
          </select>
          <span className="unit" />
        </>
      );
      break;
  }
  return (
    <li className="set-row">
      <span className="set-label" title={item.label}>
        {item.label}
      </span>
      <span className="set-ctl">
        {overridden && !disabled && (
          <button
            type="button"
            className="link-btn"
            aria-label={`${name} 기본값으로`}
            onClick={() => {
              onChange(null);
              // 버튼이 사라지므로 포커스는 그 줄의 입력으로 간다.
              inputRef.current?.focus();
            }}
          >
            기본값으로
          </button>
        )}
        {control}
      </span>
    </li>
  );
}

type InputRef = RefObject<HTMLInputElement | HTMLSelectElement | null>;

/** 단계에 맞춘 소수 자리로 반올림한다(0.1 + 0.2 같은 끝자리를 없앤다). */
function roundTo(n: number, step: number) {
  const digits = (String(step).split(".")[1] ?? "").length;
  return Number(n.toFixed(digits));
}

function NumberInput({
  item,
  name,
  value,
  disabled,
  inputRef,
  onChange,
}: {
  item: Extract<SettingItem, { type: "number" }>;
  name: string;
  value: number;
  disabled: boolean;
  inputRef: InputRef;
  onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const clamp = (n: number) => roundTo(Math.min(item.max, Math.max(item.min, n)), item.step);

  /** 범위 밖이면 범위 끝으로 맞추고, 숫자가 아니면 앞의 값으로 돌아간다. */
  function commit() {
    if (draft === null) return;
    const n = Number(draft.trim());
    setDraft(null);
    if (draft.trim() !== "" && Number.isFinite(n) && clamp(n) !== value) onChange(clamp(n));
  }

  return (
    <>
      <input
        ref={(el) => {
          inputRef.current = el;
        }}
        className="input input--num"
        type="text"
        inputMode="decimal"
        aria-label={name}
        value={draft ?? String(value)}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            const base = draft !== null && Number.isFinite(Number(draft)) ? Number(draft) : value;
            const next = clamp(base + (e.key === "ArrowUp" ? item.step : -item.step));
            setDraft(null);
            if (next !== value) onChange(next);
          }
        }}
      />
      <span className="unit">{item.unit}</span>
    </>
  );
}

function ColorInput({
  name,
  value,
  shown,
  follows,
  disabled,
  inputRef,
  onChange,
}: {
  name: string;
  /** 적어 둔 값(덮어쓴 값이나 테마의 값). 없으면 null: 기본 제공 테마의 값이거나 다른 색을 따른다. */
  value: string | null;
  shown: string | null;
  /** 비워 둘 수 있는 색이면 따르는 색의 설명(`눌린 바탕을 따름`). */
  follows: string | null;
  disabled: boolean;
  inputRef: InputRef;
  onChange: (value: string | null) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  // 적어 둔 값은 적은 그대로, 기본 제공 테마의 색은 #rrggbb로 보인다. 따르는 색은 비어 있고 자리 표시 글자가 보인다.
  const text = draft ?? value ?? (follows ? "" : (shown ?? ""));
  const invalid = draft !== null && draft.trim() !== "" && !CSS.supports("color", draft);

  return (
    <>
      <input
        className={value === null && follows ? "swatch swatch--auto" : "swatch"}
        type="color"
        aria-label={`${name} 색 고르기`}
        value={shown ?? "#000000"}
        disabled={disabled}
        onChange={(e) => {
          setDraft(null);
          onChange(e.target.value);
        }}
      />
      <input
        ref={(el) => {
          inputRef.current = el;
        }}
        className="input"
        type="text"
        aria-label={name}
        aria-invalid={invalid || undefined}
        placeholder={follows ?? undefined}
        spellCheck={false}
        value={text}
        disabled={disabled}
        onChange={(e) => {
          const next = e.target.value;
          setDraft(next);
          // 읽히는 순간마다 적용한다. 비워 두면(따르는 색만) 따르는 색으로 돌아간다.
          if (next.trim() === "" ? follows !== null && value !== null : CSS.supports("color", next) && next !== value) {
            onChange(next.trim() === "" ? null : next);
          }
        }}
        onBlur={() => setDraft(null)}
        onKeyDown={(e) => {
          if (e.key === "Enter") setDraft(null);
        }}
      />
    </>
  );
}

function FontInput({
  name,
  value,
  hint,
  disabled,
  inputRef,
  onChange,
}: {
  name: string;
  value: string;
  hint: string;
  disabled: boolean;
  inputRef: InputRef;
  onChange: (value: string | null) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);

  /** 비우면 테마의 글꼴로, CSS 글꼴 목록으로 읽히지 않으면 앞의 값으로 돌아간다. */
  function commit() {
    if (draft === null) return;
    const next = draft.trim();
    setDraft(null);
    if (next === value) return;
    if (next === "") onChange(null);
    else if (CSS.supports("font-family", next)) onChange(next);
  }

  return (
    <input
      ref={(el) => {
        inputRef.current = el;
      }}
      className="input input--wide"
      type="text"
      aria-label={name}
      placeholder={hint}
      spellCheck={false}
      value={draft ?? value}
      disabled={disabled}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          commit();
        }
      }}
    />
  );
}

/** 항목 칸 안에서 지금 보이는 색들(`#rrggbb`)을 읽는다. 테마나 값이 바뀌면(`key`) 다시 읽는다. */
export function useShownColors(container: RefObject<HTMLElement | null>, items: SettingItem[], key: string) {
  const [colors, setColors] = useState<Record<string, string | null>>({});
  useLayoutEffect(() => {
    const host = container.current;
    if (!host) return;
    const next: Record<string, string | null> = {};
    for (const item of items) {
      if (item.type === "color" || item.type === "followColor") next[item.key] = colorHex(`var(${item.cssVar})`, host);
    }
    setColors(next);
    // 항목 표는 바뀌지 않는다.
  }, [container, key]);
  return colors;
}
