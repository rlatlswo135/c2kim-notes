import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

/** 키보드 ←→ 한 번에 바뀌는 너비. */
const KEY_STEP = 16;

interface Props {
  width: number;
  min: number;
  max: number;
  /** 바뀐 너비(이미 최소·최대 안으로 맞춘 값). */
  onChange: (width: number) => void;
  /** 두 번 클릭: 기본 너비로. */
  onReset: () => void;
  /** 칸이 있는 쪽. 오른쪽이면 왼쪽으로 끌거나 `←`를 누를 때 칸이 넓어진다. */
  side: "left" | "right";
  /** 화면 낭독 이름. 기본은 목록의 손잡이. */
  label?: string;
  className?: string;
}

/** 칸(목록·목차)과 편집 영역의 경계 위 손잡이. 끌거나 ←→·Home·End로 칸 너비를 바꾼다. */
export function SideResizer({ width, min, max, onChange, onReset, side, label = "목록 너비", className = "" }: Props) {
  /** 오른쪽으로 끌 때 목록 너비가 느는 방향(목록이 오른쪽이면 줄어든다). */
  const dir = side === "left" ? 1 : -1;
  const start = useRef<{ x: number; width: number } | null>(null);
  const [active, setActive] = useState(false);
  const clamp = (w: number) => Math.round(Math.min(max, Math.max(min, w)));

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    // 끄는 동안 글자가 선택되지 않게 한다.
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { x: e.clientX, width };
    setActive(true);
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    if (!start.current) return;
    onChange(clamp(start.current.width + dir * (e.clientX - start.current.x)));
  }

  function end() {
    start.current = null;
    setActive(false);
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const next = { ArrowLeft: width - dir * KEY_STEP, ArrowRight: width + dir * KEY_STEP, Home: min, End: max }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    onChange(clamp(next));
  }

  return (
    <div
      className={["side-resizer", className, active ? "is-active" : ""].filter(Boolean).join(" ")}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
    />
  );
}
