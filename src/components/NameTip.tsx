import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

const GAP = 4;

/** 잘린 이름에 마우스를 올리거나 키보드 포커스가 온 지 이만큼 뒤에 전체 이름을 띄운다. */
const TIP_DELAY_MS = 500;

/**
 * 줄의 전체 이름 표시. `schedule`은 0.5초 뒤 그 줄의 이름(`:scope > .name`)이 실제로 말줄임으로 잘려 있으면
 * (⋯ 버튼 때문에 잘린 것도) 띄운다. `tip`이 있으면 `<NameTip {...tip} />`으로 그린다.
 */
export function useNameTip() {
  const [tip, setTip] = useState<Props | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const schedule = useCallback((row: HTMLElement, text: string) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const name = row.querySelector<HTMLElement>(":scope > .name");
      // 한 줄 말줄임(가로)이나 두 줄에서 자른 것(세로) 모두.
      const clipped = name && (name.scrollWidth > name.clientWidth || name.scrollHeight > name.clientHeight);
      if (!clipped || !row.isConnected) return;
      setTip({ text, row: row.getBoundingClientRect(), nameLeft: name.getBoundingClientRect().left });
    }, TIP_DELAY_MS);
  }, []);

  const hide = useCallback(() => {
    clearTimeout(timer.current);
    setTip(null);
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);
  return { tip, schedule, hide };
}

interface Props {
  text: string;
  /** 줄의 자리와, 이름이 시작하는 가로 자리. */
  row: DOMRect;
  nameLeft: number;
}

/**
 * 잘린 이름의 전체 이름. 줄 바로 아래 4px, 이름이 시작하는 자리에 창 기준으로 띄운다(목록 칸 밖으로 넘어가도 된다).
 * 창 오른쪽·아래로 넘치면 창 안으로 당기고, 아래에 자리가 없으면 줄 위에 띄운다. 마우스로 누를 수 없다.
 */
export function NameTip({ text, row, nameLeft }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    const { offsetWidth: width, offsetHeight: height } = ref.current!;
    let top = row.bottom + GAP;
    if (top + height > window.innerHeight - GAP) top = row.top - GAP - height;
    const left = Math.max(GAP, Math.min(nameLeft, window.innerWidth - GAP - width));
    setPos({ top, left });
  }, [row, nameLeft]);

  return (
    <div ref={ref} className="tip" role="tooltip" style={pos ?? { visibility: "hidden" }}>
      {text}
    </div>
  );
}
