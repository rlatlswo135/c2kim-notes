import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ToastKind } from "../session/useNoteSession";
import { errorKind } from "../store";
import { parseSettings, parseTheme, resolveAppearance, themeFileFor, type SidePosition } from "./appearance";
import { builtinColor } from "./colors";
import { settingsStore } from "./index";
import { applyEdit } from "./memorySettings";
import { SCREEN_COLORS, type SettingValue } from "./schema";
import { builtinTheme } from "./themes";
import type { JsonObject, SettingsEdit, ThemeFile } from "./types";

const systemDarkQuery = window.matchMedia("(prefers-color-scheme: dark)");

/** 새 테마로 저장한 결과. `exists`: 같은 이름, `invalid`: 쓸 수 없는 이름. */
export type SaveThemeResult = "done" | "exists" | "invalid" | "failed";

/**
 * 노트 폴더의 설정과 내 테마(노트 화면에만 있다: 안내로 돌아가면 사라지고 기본 모습이 된다).
 * - 바꾸면 화면에 바로 걸고 파일 쓰기를 차례에 넣는다. 쓰는 동안 바뀐 값은 자리마다 마지막 것만 다음 쓰기에 넣는다.
 *   쓰지 못하면 화면은 그대로 두고 알리며, 그 값은 다음 쓰기에 다시 넣는다.
 * - 창이 다시 앞으로 오면 남은 쓰기가 끝난 뒤 파일을 다시 읽는다(밖에서 고친 것을 적용). 아직 쓰지 못한 값은 읽은 것 위에 그대로 둔다.
 * - 노트 폴더를 떠나기 전(연결해 폴더가 바뀜·창 닫기)에는 `flush`로 남은 쓰기를 마친다. 떠난 뒤에는 쓰지 않는다(다른 노트 폴더에 쓰지 않게).
 *   폴더가 바뀌면 노트 화면을 새로 만들므로 새 폴더의 설정은 새 훅이 처음부터 읽는다.
 * - 읽을 수 없는 설정 파일은 마지막으로 읽힌 설정을 그대로 쓰고 알린다(`broken`). 파일은 덮어쓰지 않는다.
 */
export function useSettings(showToast: (kind: ToastKind) => void) {
  /** 마지막으로 읽힌 설정 파일에 화면에서 바꾼 것을 더한 것. 파일이 없으면 null. */
  const [file, setFile] = useState<JsonObject | null>(null);
  const [broken, setBroken] = useState(false);
  const [themes, setThemes] = useState<ThemeFile[]>([]);
  const [systemDark, setSystemDark] = useState(systemDarkQuery.matches);
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;

  /** 아직 보내지 않은 바꾸기(자리마다 마지막 것). */
  const pending = useRef(new Map<string, SettingsEdit>());
  /** 쓰기 차례의 끝. 다시 읽기는 이것을 기다린다. */
  const writing = useRef<Promise<void>>(Promise.resolve());
  /** 화면에서 바꿀 때마다 는다. 다시 읽는 사이에 바뀌었으면 읽은 것을 버린다. */
  const version = useRef(0);
  const brokenRef = useRef(false);
  brokenRef.current = broken;
  /** 다시 읽기의 차례. 늦게 끝난 앞의 읽기는 버린다. */
  const readSeq = useRef(0);
  /** 테마 목록 읽기의 차례(다시 읽기와 저장·삭제·가져오기 뒤의 읽기가 함께 쓴다). 마지막 것만 반영한다. */
  const themesSeq = useRef(0);
  /** 진행 중인 테마 저장·삭제·가져오기·다시 만들기·열기. 노트 화면을 떠나기 전에 끝을 기다린다. */
  const ops = useRef(new Set<Promise<unknown>>());
  /** 노트 화면을 떠났다(훅이 사라졌다). 남은 쓰기는 보내지 않는다. */
  const disposed = useRef(false);
  /** 떠나는 중이다(`flush` 뒤 창 닫기·폴더 바뀜을 기다림). 새로 바꾸거나 테마 작업을 시작하지 않는다. 그만 떠나면 `stay`. */
  const leaving = useRef(false);

  const flushWrites = useCallback(() => {
    writing.current = writing.current.then(async () => {
      if (pending.current.size === 0 || disposed.current) return;
      const edits = [...pending.current.values()];
      pending.current.clear();
      try {
        await settingsStore.update(edits);
      } catch {
        // 그사이 새로 바뀐 자리는 새 값이 이긴다.
        for (const edit of edits) {
          const key = JSON.stringify(edit.path);
          if (!pending.current.has(key)) pending.current.set(key, edit);
        }
        showToastRef.current("settingsSave");
      }
    });
    return writing.current;
  }, []);

  /** 바꾸기를 화면에 걸고 쓰기 차례에 넣는다. 읽을 수 없는 설정 파일이면 아무것도 바꾸지 않는다(덮어쓰지 않는다). */
  const change = useCallback(
    (edits: SettingsEdit[]) => {
      if (edits.length === 0 || brokenRef.current || leaving.current) return;
      version.current++;
      setFile((prev) => {
        const next = structuredClone(prev ?? {});
        for (const edit of edits) applyEdit(next, edit);
        return next;
      });
      for (const edit of edits) {
        const key = JSON.stringify(edit.path);
        pending.current.delete(key);
        pending.current.set(key, edit);
      }
      void flushWrites();
    },
    [flushWrites],
  );

  /**
   * 파일을 다시 읽는다. 남은 쓰기가 끝난 뒤에 읽고, 그사이 화면에서 바꿨거나 뒤에 시작한 읽기가 있으면 버린다.
   * 쓰지 못해 남아 있는 값(다음 쓰기에 다시 넣을 값)은 읽은 설정 위에 다시 얹는다: 화면에 걸린 값이 사라지지 않는다.
   */
  const reload = useCallback(async () => {
    // 기다리는 동안 새 쓰기가 붙으면 그것까지 기다린다.
    let settled: Promise<void>;
    do {
      settled = writing.current;
      await settled;
    } while (settled !== writing.current);
    const at = version.current;
    const seq = ++readSeq.current;
    const themesAt = ++themesSeq.current;
    const [read, listed] = await Promise.allSettled([settingsStore.read(), settingsStore.listThemes()]);
    if (disposed.current) return;
    if (listed.status === "fulfilled" && themesAt === themesSeq.current) setThemes(listed.value);
    // 읽는 사이에 화면에서 바꿨거나 쓰기가 붙었거나 뒤에 시작한 읽기가 있으면 읽은 설정은 옛것일 수 있다: 버린다.
    if (at !== version.current || settled !== writing.current || seq !== readSeq.current) return;
    if (read.status === "fulfilled") {
      let next = read.value;
      if (pending.current.size > 0) {
        next = structuredClone(next ?? {});
        for (const edit of pending.current.values()) applyEdit(next, edit);
      }
      setFile(next);
      setBroken(false);
    } else {
      setBroken(true);
      showToastRef.current("settingsRead");
    }
  }, []);

  useEffect(() => {
    disposed.current = false;
    void reload();
    const stop = settingsStore.onWindowFocus(() => void reload());
    return () => {
      disposed.current = true;
      stop();
    };
  }, [reload]);

  /**
   * 노트 화면을 떠나기 전에: 새로 바꾸거나 테마 작업을 시작하지 못하게 하고, 진행 중인 테마 작업과(그 작업이 바꾼 설정까지)
   * 남은 쓰기를 모두 마친다. 남은 쓰기가 없으면 true(쓰지 못한 값이 남으면 이미 알렸고 false).
   * true는 파일에 쓸 값이 남지 않았다는 뜻이다: 실패한 테마 작업(저장·가져오기 실패, 고르기 취소)은 그 작업이 이미 알렸다.
   * 떠나지 않게 되면(닫기 취소, 연결 실패) `stay`를 부른다.
   */
  const flush = useCallback(async () => {
    leaving.current = true;
    // 기다리는 동안 들어온 작업(떠나기 직전에 시작된 것)까지 마친다.
    do {
      while (ops.current.size > 0) await Promise.allSettled([...ops.current]);
      await flushWrites();
    } while (ops.current.size > 0);
    return pending.current.size === 0;
  }, [flushWrites]);

  const stay = useCallback(() => {
    leaving.current = false;
  }, []);

  /** 테마 작업을 시작하고 진행 중인 작업으로 기록한다(`flush`가 기다린다). 떠나는 중이면 시작하지 않고 `idle`을 돌려준다. */
  const track = useCallback(<T,>(start: () => Promise<T>, idle: T): Promise<T> => {
    if (leaving.current) return Promise.resolve(idle);
    const work = start();
    ops.current.add(work);
    void work.finally(() => ops.current.delete(work)).catch(() => {});
    return work;
  }, []);

  useEffect(() => {
    const onChange = () => setSystemDark(systemDarkQuery.matches);
    systemDarkQuery.addEventListener("change", onChange);
    return () => systemDarkQuery.removeEventListener("change", onChange);
  }, []);

  const settings = useMemo(() => parseSettings(file), [file]);
  const appearance = useMemo(() => resolveAppearance(settings, themes, systemDark), [settings, themes, systemDark]);

  const setOverride = useCallback(
    (key: string, value: SettingValue | null) =>
      change([value === null ? { op: "remove", path: ["overrides", key] } : { op: "set", path: ["overrides", key], value }]),
    [change],
  );
  const setTheme = useCallback((theme: string) => change([{ op: "set", path: ["theme"], value: theme }]), [change]);
  const setSidePosition = useCallback(
    (side: SidePosition) => change([{ op: "set", path: ["sidePosition"], value: side }]),
    [change],
  );
  /** `모두 되돌리기`: 덮어쓴 값을 모두 지운다(파일의 모르는 항목·이상한 값은 남는다). */
  const resetOverrides = useCallback(
    () => change(Object.keys(settings.overrides).map((key) => ({ op: "remove", path: ["overrides", key] }))),
    [change, settings.overrides],
  );

  const reloadThemes = useCallback(async () => {
    const at = ++themesSeq.current;
    try {
      const listed = await settingsStore.listThemes();
      if (at === themesSeq.current) setThemes(listed);
    } catch {
      // 목록을 읽지 못하면 앞의 목록을 그대로 둔다.
    }
  }, []);

  /**
   * 지금 테마의 값에 덮어쓴 값을 합쳐 새 테마로 저장하고 그 테마를 고른다. 덮어쓴 값은 비운다(보이는 모습은 그대로).
   * `base`는 지금 보이는 바탕 쪽이고, 색 조합이면 그 색들이 값에 들어간다. 비워 둔 따라오는 색은 비운 채다.
   */
  const saveTheme = useCallback(
    (name: string) => {
      const work = async (): Promise<SaveThemeResult> => {
        const builtin = builtinTheme(settings.theme);
        const values: Record<string, SettingValue> = {};
        if (builtin?.group === "combo") {
          for (const item of SCREEN_COLORS) {
            const hex = builtinColor(builtin.id, item.cssVar);
            if (hex) values[item.key] = hex;
          }
        }
        const base = builtin ? (builtin.dark ?? systemDark) : appearance.dataTheme === "dark";
        const theme = { base: base ? "dark" : "light", values: { ...values, ...appearance.themeValues, ...settings.overrides } };
        try {
          await settingsStore.saveTheme(name, theme);
        } catch (e) {
          const kind = errorKind(e);
          return kind === "exists" || kind === "invalid" ? kind : "failed";
        }
        await reloadThemes();
        change([
          { op: "set", path: ["theme"], value: name },
          ...Object.keys(settings.overrides).map((key): SettingsEdit => ({ op: "remove", path: ["overrides", key] })),
        ]);
        return "done";
      };
      return track(work, "failed" as SaveThemeResult);
    },
    [settings, appearance, systemDark, change, reloadThemes, track],
  );

  /** 내 테마 파일을 지운다. 지금 쓰는 테마의 파일이었으면 `밝음`으로 돌아간다. 지웠으면 true. */
  const deleteTheme = useCallback(
    (target: ThemeFile) => {
      const work = async () => {
        const wasCurrent = themeFileFor(themes, settings.theme)?.file === target.file;
        try {
          await settingsStore.deleteTheme(target.file);
        } catch {
          await reloadThemes();
          return false;
        }
        await reloadThemes();
        if (wasCurrent) setTheme("light");
        return true;
      };
      return track(work, false);
    },
    [themes, settings.theme, setTheme, reloadThemes, track],
  );

  /** `테마 가져오기…`. 들어온 테마의 이름(고르지 않았거나 실패하면 null). 테마가 아니면 알린다. */
  const importTheme = useCallback(() => {
    const work = async () => {
      try {
        const name = await settingsStore.importTheme();
        if (name !== null) await reloadThemes();
        return name;
      } catch {
        showToastRef.current("themeImport");
        return null;
      }
    };
    return track(work, null);
  }, [reloadThemes, track]);

  const openSettingsFile = useCallback(() => {
    const work = async () => {
      await writing.current;
      try {
        await settingsStore.openSettingsFile(file ?? { theme: settings.theme, sidePosition: settings.sidePosition, overrides: {} });
      } catch {
        showToastRef.current("openFile");
      }
    };
    return track(work, undefined);
  }, [file, settings, track]);

  const openThemesFolder = useCallback(
    () =>
      track(
        () => settingsStore.openThemesFolder().catch(() => showToastRef.current("openFile")),
        undefined,
      ),
    [track],
  );

  /** `기본값으로 다시 만들기`(읽을 수 없는 설정 파일): 기본 설정으로 덮어쓴다. 했으면 true. */
  const rebuild = useCallback(() => {
    const work = async () => {
      await writing.current;
      const defaults: JsonObject = { theme: "light", sidePosition: "left", overrides: {} };
      try {
        await settingsStore.reset(defaults);
      } catch {
        showToastRef.current("settingsSave");
        return false;
      }
      // 다시 만들기 전에 쓰지 못했던 값은 버린다(사용자가 기본값으로 덮어쓰기를 골랐다).
      pending.current.clear();
      version.current++;
      setFile(defaults);
      setBroken(false);
      return true;
    };
    return track(work, false);
  }, [track]);

  return {
    settings,
    appearance,
    flush,
    stay,
    themes,
    broken,
    setOverride,
    setTheme,
    setSidePosition,
    resetOverrides,
    saveTheme,
    deleteTheme,
    importTheme,
    openSettingsFile,
    openThemesFolder,
    rebuild,
  };
}

export type SettingsController = ReturnType<typeof useSettings>;

/** 내 테마 파일의 뜻(읽을 수 없으면 null). 색 조각·목록에 쓴다. */
export function themeOf(file: ThemeFile) {
  return file.theme && parseTheme(file.theme);
}
