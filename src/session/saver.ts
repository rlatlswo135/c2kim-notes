import type { SaveStatus } from "../components/StatusBar";
import type { NoteFile, NoteStore } from "../store";
import { remapPath } from "../store/rules";

/** 입력이 멈추고 이만큼 지나면 저장한다. */
export const SAVE_DELAY_MS = 1000;

interface Events {
  onStatus: (status: SaveStatus) => void;
  onSaveFailed: () => void;
}

/**
 * 열린 노트 하나의 자동 저장.
 * - 입력하면 바로 `저장 중…`, 입력이 멈추고 1초 뒤 저장. 화면 내용과 저장한 내용이 같아졌을 때만 `저장됨`.
 * - 같은 노트의 저장은 한 번에 하나씩 차례로 하고, 저장하는 동안 들어온 입력은 그 뒤 최신 내용으로 다시 저장한다.
 * - 고치지 않은 노트는 파일을 다시 쓰지 않는다.
 * - 실패하면 `저장 안 됨`이 되고, 다음 입력 뒤(또는 flush 때) 다시 시도한다.
 */
export function createSaver(store: Pick<NoteStore, "writeNote">, events: Events, delayMs = SAVE_DELAY_MS) {
  let path: string | null = null;
  let format = { crlf: false, bom: false };
  /** 마지막으로 저장(또는 연)한 내용. */
  let saved = "";
  /** 화면의 최신 내용. */
  let latest = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** 입력할 때마다 하나씩 는다. 확인 창의 승인이 어느 내용에 대한 것인지 가리는 데 쓴다. */
  let version = 0;
  /** 노트를 열 때마다 하나씩 는다. 경로는 이름 바꾸기로 바뀔 수 있으므로 같은 노트인지는 이 값으로 본다. */
  let opened = 0;
  /** 저장과 경로 바꾸기의 차례. 앞의 일이 실패해도 다음 일은 한다. */
  let queue: Promise<unknown> = Promise.resolve();
  /**
   * 지우기가 실패했을 때 기다리던 자동 저장(지우기를 요청한 뒤의 입력)이 있었다. 그 자동 저장 한 번은 실패해도 토스트로 알리지 않는다
   * (상태만 `저장 안 됨`): 지우기와 엮인 저장의 실패가 `삭제하지 못했습니다`를 덮지 않게. 새 입력이나 flush의 저장 실패는 평소대로 알린다.
   */
  let quietAutoSave = false;

  /**
   * 지금 화면 내용을 저장 차례 끝에 넣는다. 내용은 넣을 때 정한다: 앞의 저장을 기다리는 동안 들어온 입력(예: 지우기를 요청한 뒤의 입력)을
   * 이 저장이 대신 쓰지 않는다. 그 입력은 그 입력의 자동 저장이 쓴다. 차례가 왔을 때 다른 노트가 열려 있거나 노트가 닫혔으면 쓰지 않는다.
   */
  function save(quiet = false): Promise<boolean> {
    const note = opened;
    const content = latest;
    const run = queue.then(async () => {
      const target = path;
      if (opened !== note || target === null || content === saved) return true;
      try {
        await store.writeNote(target, content, format);
      } catch {
        if (opened === note) {
          events.onStatus("failed");
          if (!quiet) events.onSaveFailed();
        }
        return false;
      }
      if (opened === note) saved = content;
      return true;
    });
    queue = run;
    return run;
  }

  /**
   * 경로를 바꾸거나 지우기 전에, 저장 차례 안에서 저장하지 않은 내용(`content`, 기본은 화면의 최신 내용)을 지금 경로에 쓴다.
   * 쓰지 못하면 실패를 알리고 false. 그사이 다른 노트가 열렸으면 쓰지 않는다.
   * 최신 내용을 쓸 때는 기다리던 저장을 여기서 한다: 실패해도 그 타이머가 뒤에 다시 실패해 이 결과의 알림을 덮지 않게 한다.
   * 그보다 앞의 내용을 쓸 때는 타이머를 남겨, 뒤의 입력이 (지우기가 실패하면) 이어서 저장되게 한다.
   */
  async function writePending(note: number, content = latest): Promise<boolean> {
    const target = path;
    if (opened !== note || target === null || content === saved) return true;
    if (content === latest) {
      clearTimeout(timer);
      timer = undefined;
    }
    try {
      await store.writeNote(target, content, format);
    } catch {
      if (opened === note) {
        events.onStatus("failed");
        events.onSaveFailed();
      }
      return false;
    }
    if (opened === note) saved = content;
    return true;
  }

  function markSavedIfClean(note: number) {
    if (opened === note && timer === undefined && latest === saved) events.onStatus("saved");
  }

  return {
    /** 새 노트를 연다. 이전 노트에 남은 저장 대기는 버린다. */
    open(notePath: string, file: NoteFile) {
      clearTimeout(timer);
      timer = undefined;
      opened++;
      path = notePath;
      format = file.format;
      saved = latest = file.content;
      events.onStatus("saved");
    },

    get path() {
      return path;
    },

    get version() {
      return version;
    },

    edit(content: string) {
      if (path === null) return;
      const note = opened;
      latest = content;
      version++;
      events.onStatus("saving");
      quietAutoSave = false;
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        const quiet = quietAutoSave;
        quietAutoSave = false;
        void save(quiet).then((ok) => ok && markSavedIfClean(note));
      }, delayMs);
    },

    /**
     * 열린 노트나 그 노트가 든 폴더(`entry`)의 경로를 `change`로 바꾼다. 저장 차례 안에서 하므로 그동안 저장은 기다린다.
     * 먼저 저장하지 않은 내용을 지금 경로에 쓰고, 쓰지 못하면 바꾸지 않고 `saveFailed`.
     * 바꾼 뒤 열린 노트가 여전히 그 노트일 때만 저장 경로를 새 경로로 바꾼다. 바꾸는 동안 입력한 내용은
     * 다음 차례에 새 경로(바꾸기가 실패했으면 원래 경로)로 저장된다. `change`의 오류는 그대로 던진다.
     */
    relocate(entry: string, change: () => Promise<string>): Promise<{ kind: "moved"; to: string } | { kind: "saveFailed" }> {
      const run = queue.then(async () => {
        const target = path;
        const note = opened;
        if (!(await writePending(note))) return { kind: "saveFailed" } as const;
        let to: string;
        try {
          to = await change();
        } catch (e) {
          // 먼저 한 저장은 됐을 수 있다. 바꾸기만 실패했으면 저장 상태는 실제 저장 결과를 따른다.
          markSavedIfClean(note);
          throw e;
        }
        const moved = target === null ? null : remapPath(target, entry, to);
        if (moved !== null && opened === note) {
          path = moved;
          markSavedIfClean(note);
        }
        return { kind: "moved", to } as const;
      });
      queue = run.catch(() => undefined);
      return run;
    },

    /**
     * 열린 노트나 그 노트가 든 폴더(`entry`)를 지운다(`remove`). 요청한 때의 내용을 먼저 저장하고, 쓰지 못하면 지우지 않고 `saveFailed`.
     * 지운 뒤 열린 노트가 그 안에 있었으면 그 노트를 닫는다: 요청한 뒤 입력한 내용은 어디에도 저장하지 않고 버린다.
     * 지우지 못했으면 그 입력은 화면에 남아 평소처럼 저장된다.
     * `remove`의 오류는 그대로 던진다.
     */
    remove(entry: string, remove: () => Promise<unknown>): Promise<"removed" | "saveFailed"> {
      // 지우기를 요청한 때의 내용으로 고정한다. 앞의 저장을 기다리는 동안 입력한 것이 휴지통의 파일에 들어가지 않게.
      const note = opened;
      const content = latest;
      const run = queue.then(async () => {
        if (!(await writePending(note, content))) {
          quietAutoSave = timer !== undefined;
          return "saveFailed" as const;
        }
        try {
          await remove();
        } catch (e) {
          quietAutoSave = timer !== undefined;
          markSavedIfClean(note);
          throw e;
        }
        if (opened === note && path !== null && remapPath(path, entry, entry) !== null) {
          clearTimeout(timer);
          timer = undefined;
          opened++;
          path = null;
          saved = latest = "";
        }
        return "removed" as const;
      });
      queue = run.catch(() => undefined);
      return run;
    },

    /**
     * 기다리던 저장을 지금 한다. 저장하는 동안 들어온 입력도 이어서 저장해 화면 내용이 모두 저장될 때까지 간다.
     * 쓰기가 실패했을 때만 false.
     */
    async flush(): Promise<boolean> {
      const note = opened;
      let ok = true;
      do {
        clearTimeout(timer);
        timer = undefined;
        quietAutoSave = false;
        ok = await save();
      } while (ok && opened === note && latest !== saved);
      if (path !== null) markSavedIfClean(note);
      return ok;
    },
  };
}

export type Saver = ReturnType<typeof createSaver>;
