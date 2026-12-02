import type { SaveStatus } from "../components/StatusBar";
import type { NoteFile, NoteStore } from "../store";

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
  let queue: Promise<unknown> = Promise.resolve();

  function save(): Promise<boolean> {
    const run = queue.then(async () => {
      const target = path;
      const content = latest;
      if (target === null || content === saved) return true;
      try {
        await store.writeNote(target, content, format);
      } catch {
        if (path === target) {
          events.onStatus("failed");
          events.onSaveFailed();
        }
        return false;
      }
      if (path === target) saved = content;
      return true;
    });
    queue = run;
    return run;
  }

  function markSavedIfClean(target: string) {
    if (path === target && timer === undefined && latest === saved) events.onStatus("saved");
  }

  return {
    /** 새 노트를 연다. 이전 노트에 남은 저장 대기는 버린다. */
    open(notePath: string, file: NoteFile) {
      clearTimeout(timer);
      timer = undefined;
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
      const target = path;
      latest = content;
      version++;
      events.onStatus("saving");
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        void save().then((ok) => ok && markSavedIfClean(target));
      }, delayMs);
    },

    /**
     * 기다리던 저장을 지금 한다. 저장하는 동안 들어온 입력도 이어서 저장해 화면 내용이 모두 저장될 때까지 간다.
     * 쓰기가 실패했을 때만 false.
     */
    async flush(): Promise<boolean> {
      const target = path;
      let ok = true;
      do {
        clearTimeout(timer);
        timer = undefined;
        ok = await save();
      } while (ok && path === target && latest !== saved);
      if (target !== null) markSavedIfClean(target);
      return ok;
    },
  };
}

export type Saver = ReturnType<typeof createSaver>;
