import { BLOCK_ICONS, type BlockIconName } from "./blockIcons";

export function ChevronIcon() {
  return (
    <svg className="chev" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 목록 접기 아이콘. 세로선은 목록이 있는 쪽이다. */
export function SidebarIcon({ side = "left" }: { side?: "left" | "right" }) {
  return (
    <svg className="ico" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d={side === "left" ? "M6 3v10" : "M10 3v10"} stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function AlertIcon() {
  return (
    <svg className="ico" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 4.5v4.25" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="8" cy="11.25" r="0.9" fill="currentColor" />
    </svg>
  );
}

export function CloseIcon() {
  return (
    <svg className="ico" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function FolderPlusIcon() {
  return (
    <svg className="ico" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M1.75 4.5c0-.83.67-1.5 1.5-1.5h2.6l1.5 1.5h5.4c.83 0 1.5.67 1.5 1.5v5.5c0 .83-.67 1.5-1.5 1.5h-9.5c-.83 0-1.5-.67-1.5-1.5z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path d="M8 7v3.5M6.25 8.75h3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function SearchIcon() {
  return (
    <svg className="ico" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="7" cy="7" r="4.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M10.25 10.25l3.25 3.25" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function ChevronUpIcon() {
  return (
    <svg className="ico" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4 10l4-4 4 4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ChevronDownIcon() {
  return (
    <svg className="ico" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 목차: 들여 쓴 선 세 줄. */
export function TocIcon() {
  return (
    <svg className="ico" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2.75 4h10.5M5.75 8h7.5M8.75 12h4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function MoreIcon() {
  return (
    <svg className="ico" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="3.5" cy="8" r="1.25" fill="currentColor" />
      <circle cx="8" cy="8" r="1.25" fill="currentColor" />
      <circle cx="12.5" cy="8" r="1.25" fill="currentColor" />
    </svg>
  );
}

export function GearIcon() {
  return (
    <svg className="ico" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M8 1.75l1 1.6 1.85-.45.55 1.8 1.8.55-.45 1.85 1.6 1-1.6 1 .45 1.85-1.8.55-.55 1.8-1.85-.45-1 1.6-1-1.6-1.85.45-.55-1.8-1.8-.55.45-1.85-1.6-1 1.6-1-.45-1.85 1.8-.55.55-1.8 1.85.45z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <circle cx="8" cy="8" r="2.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

/** 연결됨: 동그라미 안의 체크. */
export function ConnectedIcon() {
  return (
    <svg className="ico" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M5.25 8.25l1.9 1.9 3.6-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 연결되지 않음: 점선 동그라미. */
export function NotConnectedIcon() {
  return (
    <svg className="ico" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2.6 2.3" />
    </svg>
  );
}

/** 슬래시 메뉴의 항목 아이콘. 모양은 blockIcons.ts에 있다(편집기의 콜아웃 이름표와 같은 그림). */
export function BlockIcon({ name }: { name: BlockIconName }) {
  return (
    <svg className="ico" viewBox="0 0 16 16" aria-hidden="true">
      {BLOCK_ICONS[name].map((shape, i) => {
        if (shape.kind === "dot") return <circle key={i} cx={shape.cx} cy={shape.cy} r={shape.r} fill="currentColor" />;
        if (shape.kind === "text") {
          return (
            <text key={i} x={shape.x} y={shape.y} fontSize={shape.size} fontWeight="700" textAnchor="middle" fill="currentColor">
              {shape.text}
            </text>
          );
        }
        const Tag = shape.tag;
        return <Tag key={i} {...shape.attrs} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />;
      })}
    </svg>
  );
}
