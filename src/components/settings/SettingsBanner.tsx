import { AlertIcon } from "../Icons";

interface Props {
  onRebuild: () => void;
  onOpenFile: () => void;
}

/** 읽을 수 없는 `settings.json`: 창 맨 위(항목과 예시 글 위)에 걸친 안내. 이 동안 항목은 바꿀 수 없다. */
export function SettingsBanner({ onRebuild, onOpenFile }: Props) {
  return (
    <div className="set-banner" role="alert">
      <AlertIcon />
      <p>settings.json을 읽지 못했습니다. 파일을 고치거나 기본값으로 다시 만드세요.</p>
      <span className="set-ctl">
        <button type="button" className="btn" onClick={onRebuild}>
          기본값으로 다시 만들기
        </button>
        <button type="button" className="btn btn--text" onClick={onOpenFile}>
          settings.json 열기
        </button>
      </span>
    </div>
  );
}
