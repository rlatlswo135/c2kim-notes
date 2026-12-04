import { useRef } from "react";
import type { SidePosition } from "../../settings/appearance";
import { SCREEN_COLORS } from "../../settings/schema";
import type { SettingsController } from "../../settings/useSettings";
import { useShownColors } from "./SettingRow";
import { SettingRows } from "./TextPane";

interface Props {
  look: SettingsController;
  disabled: boolean;
  layoutKey: string;
}

const SIDES: { id: SidePosition; label: string }[] = [
  { id: "left", label: "왼쪽" },
  { id: "right", label: "오른쪽" },
];

/** `화면` 묶음: 색 열하나와 배치(노트 목록 위치). */
export function ScreenPane({ look, disabled, layoutKey }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const shown = useShownColors(host, SCREEN_COLORS, layoutKey);
  const side = look.settings.sidePosition;
  return (
    <div ref={host}>
      <div className="set-h">
        <h2>화면</h2>
      </div>
      <h3 className="set-sec">색</h3>
      <SettingRows look={look} items={SCREEN_COLORS} section={null} shown={shown} disabled={disabled} />
      <h3 className="set-sec">배치</h3>
      <ul className="set-rows">
        <li className="set-row">
          <span className="set-label" id="set-side-label">
            노트 목록 위치
          </span>
          <span className="set-ctl">
            <span className="seg" role="radiogroup" aria-labelledby="set-side-label">
              {SIDES.map(({ id, label }) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={side === id}
                  disabled={disabled}
                  onClick={() => side !== id && look.setSidePosition(id)}
                >
                  {label}
                </button>
              ))}
            </span>
          </span>
        </li>
      </ul>
    </div>
  );
}
