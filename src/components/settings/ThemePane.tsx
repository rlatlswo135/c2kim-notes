import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { parseTheme, themeFileFor } from "../../settings/appearance";
import { cssValue, settingItem } from "../../settings/schema";
import { BUILTIN_THEMES, isBuiltinThemeName } from "../../settings/themes";
import type { SettingsController } from "../../settings/useSettings";
import type { ThemeFile } from "../../settings/types";
import type { ConfirmRequest } from "../../session/useNoteSession";
import { isInvalidName, isSameName } from "../../store/rules";
import { AlertIcon } from "../Icons";
import { NameTip, useNameTip } from "../NameTip";

interface Props {
  look: SettingsController;
  ask: (request: ConfirmRequest) => Promise<boolean>;
  /** 설정 파일을 읽지 못했다: 테마 고르기와 값을 바꾸는 버튼은 막는다(폴더·파일 열기는 된다). */
  disabled: boolean;
  onSaveFailed: () => void;
}

interface Choice {
  /** 고르면 설정에 들어가는 테마 이름. 같은 이름에 가려진 파일은 `file:파일 이름`(고를 수 없다). */
  id: string;
  label: string;
  mine?: ThemeFile;
  /** 같은 이름의 다른 파일이 그 테마로 쓰인다: 이 파일은 쓰이지 않고 지울 수만 있다. */
  shadowed?: boolean;
}

/** `테마` 묶음: 기본 셋 · 색 조합 여섯 · 내 테마(이름 순). 한 덩어리의 고르기이고 ↑↓로 옮기면 바로 그 테마가 걸린다. */
export function ThemePane({ look, ask, disabled, onSaveFailed }: Props) {
  const { settings, themes } = look;
  const changed = Object.keys(settings.overrides).length;
  const groups: { label: string; choices: Choice[] }[] = [
    { label: "기본", choices: BUILTIN_THEMES.filter((t) => t.group === "basic") },
    { label: "색 조합", choices: BUILTIN_THEMES.filter((t) => t.group === "combo") },
    {
      label: "내 테마",
      choices: themes.map((t) =>
        themeFileFor(themes, t.name) === t
          ? { id: t.name, label: t.name, mine: t }
          : { id: `file:${t.file}`, label: `${t.file} (같은 이름의 테마가 있어 쓰지 않음)`, mine: t, shadowed: true },
      ),
    },
  ];
  const choices = groups.flatMap((g) => g.choices);
  const rows = useRef(new Map<string, HTMLLIElement>());
  const deleteButtons = useRef(new Map<string, HTMLButtonElement>());
  const { tip, schedule, hide } = useNameTip();
  /** 저장·지우기·가져오기 뒤 목록이 바뀌면 그 줄을 보이게(`focus`면 포커스까지) 한다. */
  const [reveal, setReveal] = useState<{ id: string; focus: boolean } | null>(null);
  const [naming, setNaming] = useState(false);
  const saveButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!reveal) return;
    const row = rows.current.get(reveal.id);
    if (!row) return;
    row.scrollIntoView({ block: "nearest" });
    if (reveal.focus) row.focus();
    setReveal(null);
  }, [reveal, themes, settings.theme]);

  const focusable = choices.some((c) => c.id === settings.theme) ? settings.theme : choices[0].id;

  function choose(choice: Choice) {
    if (!disabled && !choice.shadowed && choice.id !== settings.theme) look.setTheme(choice.id);
  }

  function onRowKey(e: KeyboardEvent, at: number) {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    let to = step === undefined ? { Home: 0, End: choices.length - 1 }[e.key] : (at + step + choices.length) % choices.length;
    if (e.key === " " || e.key === "Enter") to = at;
    if (to === undefined || e.target !== e.currentTarget) return;
    e.preventDefault();
    choose(choices[to]);
    rows.current.get(choices[to].id)?.focus();
  }

  async function remove(choice: Choice & { mine: ThemeFile }) {
    const ok = await ask({ kind: "deleteTheme", name: choice.shadowed ? choice.mine.file : choice.mine.name });
    if (!ok) {
      deleteButtons.current.get(choice.id)?.focus();
      return;
    }
    const wasCurrent = choice.id === settings.theme;
    await look.deleteTheme(choice.mine);
    setReveal({ id: wasCurrent ? "light" : settings.theme, focus: true });
  }

  async function importTheme() {
    const name = await look.importTheme();
    if (name !== null) setReveal({ id: name, focus: false });
  }

  return (
    <>
      <div className="set-h">
        <h2>테마</h2>
        {changed > 0 && (
          <span className="set-changed">
            <span>바꾼 값 {changed}개</span>
            <button type="button" className="link-btn" disabled={disabled} onClick={look.resetOverrides}>
              모두 되돌리기
            </button>
          </span>
        )}
      </div>
      <div role="radiogroup" aria-label="테마" aria-disabled={disabled || undefined}>
        {groups.map(
          ({ label, choices: list }) =>
            list.length > 0 && (
              <div key={label}>
                <p className="set-label-sm" aria-hidden="true">
                  {label}
                </p>
                <ul className="theme-list" role="none">
                  {list.map((choice) => {
                    const at = choices.indexOf(choice);
                    const checked = choice.id === settings.theme;
                    return (
                      <li
                        key={choice.id}
                        ref={(el) => {
                          if (el) rows.current.set(choice.id, el);
                          else rows.current.delete(choice.id);
                        }}
                        className="theme-row"
                        role="radio"
                        aria-checked={checked}
                        aria-label={choice.label}
                        aria-disabled={disabled || choice.shadowed || undefined}
                        tabIndex={choice.id === focusable ? 0 : -1}
                        onClick={() => choose(choice)}
                        onKeyDown={(e) => onRowKey(e, at)}
                        onMouseEnter={(e) => schedule(e.currentTarget, choice.label)}
                        onMouseLeave={hide}
                        onFocus={(e) => e.target === e.currentTarget && schedule(e.currentTarget, choice.label)}
                        onBlur={hide}
                      >
                        <span className="radio" />
                        <ThemeChip choice={choice} />
                        <span className="name">{choice.label}</span>
                        {choice.mine && (
                          <button
                            type="button"
                            ref={(el) => {
                              if (el) deleteButtons.current.set(choice.id, el);
                              else deleteButtons.current.delete(choice.id);
                            }}
                            className="link-btn"
                            aria-label={`${choice.label} 삭제`}
                            onClick={(e) => {
                              e.stopPropagation();
                              void remove({ ...choice, mine: choice.mine! });
                            }}
                          >
                            삭제
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ),
        )}
      </div>
      {naming ? (
        <NewThemeField
          themes={themes}
          onSave={async (name) => {
            const result = await look.saveTheme(name);
            if (result === "done") {
              setNaming(false);
              setReveal({ id: name, focus: true });
            } else if (result === "failed") {
              onSaveFailed();
            }
            return result;
          }}
          onCancel={() => {
            flushSync(() => setNaming(false));
            saveButton.current?.focus();
          }}
        />
      ) : (
        <div className="set-actions">
          <button type="button" ref={saveButton} className="btn" disabled={disabled} onClick={() => setNaming(true)}>
            지금 설정을 새 테마로 저장
          </button>
          <button type="button" className="btn" disabled={disabled} onClick={() => void importTheme()}>
            테마 가져오기…
          </button>
        </div>
      )}
      <div className="set-actions set-actions--tight">
        <button type="button" className="btn btn--text" onClick={() => void look.openThemesFolder()}>
          테마 폴더 열기
        </button>
        <button type="button" className="btn btn--text" onClick={() => void look.openSettingsFile()}>
          settings.json 열기
        </button>
      </div>
      {tip && <NameTip {...tip} />}
    </>
  );
}

/** 테마가 어떤 색인지 보이는 조각: 틀 바탕 | 종이 바탕 | 강조색. 내 테마는 그 테마의 값을 인라인 변수로 건다. */
function ThemeChip({ choice }: { choice: Choice }) {
  if (choice.id === "system") {
    return (
      <span className="theme-chip theme-chip--system" aria-hidden="true">
        <i data-theme="light" />
        <i data-theme="dark" />
      </span>
    );
  }
  if (!choice.mine) {
    return (
      <span className="theme-chip" aria-hidden="true" data-theme={choice.id}>
        <i />
        <i />
        <i />
      </span>
    );
  }
  // 읽을 수 없는 테마 파일은 밝음의 색으로 보인다.
  const theme = choice.mine.theme ? parseTheme(choice.mine.theme) : null;
  const style: Record<string, string> = {};
  for (const key of ["color.bg", "color.surface", "color.accent"]) {
    const value = theme?.values[key];
    if (value !== undefined) style[settingItem(key)!.cssVar] = cssValue(settingItem(key)!, value);
  }
  return (
    <span className="theme-chip" aria-hidden="true" data-theme={theme?.base ?? "light"} style={style as CSSProperties}>
      <i />
      <i />
      <i />
    </span>
  );
}

const NAME_ERRORS = { exists: "같은 이름의 테마가 이미 있습니다", invalid: "이름에 쓸 수 없는 글자가 있습니다" };

/** 새 테마 이름 칸. Enter는 저장, Esc는 이 칸만 닫는다(설정 창은 그대로). 같은 이름이면 칸을 닫지 않고 이유를 보인다. */
function NewThemeField({
  themes,
  onSave,
  onCancel,
}: {
  themes: ThemeFile[];
  onSave: (name: string) => Promise<string>;
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState<keyof typeof NAME_ERRORS | null>(null);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.focus(), []);

  async function save() {
    const trimmed = name.trim();
    if (saving || trimmed === "") return;
    if (isInvalidName(trimmed)) return setError("invalid");
    if (isBuiltinThemeName(trimmed) || themes.some((t) => isSameName(t.name, trimmed))) return setError("exists");
    setSaving(true);
    const result = await onSave(trimmed);
    setSaving(false);
    if (result === "exists" || result === "invalid") setError(result);
  }

  return (
    <div className="theme-new">
      <div className="theme-new-row">
        <input
          ref={input}
          className="input"
          type="text"
          value={name}
          placeholder="테마 이름"
          aria-label="새 테마 이름"
          aria-invalid={error !== null}
          aria-describedby={error ? "theme-name-error" : undefined}
          spellCheck={false}
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") {
              e.preventDefault();
              void save();
            } else if (e.key === "Escape") {
              e.preventDefault();
              onCancel();
            }
          }}
        />
        <button type="button" className="btn btn--primary" disabled={saving} onClick={() => void save()}>
          저장
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          취소
        </button>
      </div>
      {error && (
        <p className="field-error" id="theme-name-error" role="alert">
          <AlertIcon />
          <span>{NAME_ERRORS[error]}</span>
        </p>
      )}
    </div>
  );
}
