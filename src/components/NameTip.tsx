import { useLayoutEffect, useRef, useState } from "react";

const GAP = 4;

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
