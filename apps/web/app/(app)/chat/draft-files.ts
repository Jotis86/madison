import { newDatabaseId } from '@madison/core/api/database-id';
import { CHAT_FILES_PER_MESSAGE, chatFileRefusal, isVideoType } from '@madison/chat-tools';

import { ChatApiError, completeUpload, startUpload } from './chat-api';
import { stillOf } from './file-copies';

/** A file in the message box: it goes to Zernio's storage from here, while the person writes. */
export interface DraftFile {
  id: string;
  file: File;
  name: string;
  type: string;
  /** What this tab shows of it: the picture itself, or the still of the video once there is one. */
  preview: string | null;
  still: File | null;
  state: 'sending' | 'ready' | 'failed';
  /** 0 to 1. */
  progress: number;
  error: string | null;
  canRetry: boolean;
  /** The id of the finished upload. A picture can be ready with none: it then goes with the message, and no ad can use it. */
  upload: string | null;
}

/** So many files go out at the same time. The others wait for their turn. */
const AT_ONCE = 3;
const NOT_SENT = 'This file was not sent. Try again.';

const TYPE_OF_END: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
};
/** The type of the browser, or the end of the name where it has none: not each browser knows MOV. */
export const typeOfFile = ({ name, type }: { name: string; type: string }): string =>
  type || TYPE_OF_END[/\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? ''] || '';

/** Sends the file with the link. Only Content-Type: the storage takes no other header from a page. `fetch` does not say how far it is. */
function putFile(url: string, file: File, type: string, onProgress: (part: number) => void, stop: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    const fail = () => reject(new Error(NOT_SENT));
    request.open('PUT', url);
    request.setRequestHeader('Content-Type', type);
    request.upload.onprogress = ({ loaded, total }) => onProgress(total > 0 ? loaded / total : 0);
    request.onload = () => (request.status >= 200 && request.status < 300 ? resolve() : fail());
    request.onerror = fail;
    request.onabort = fail;
    stop.addEventListener('abort', () => request.abort(), { once: true });
    request.send(file);
  });
}

/** A clear no: a picture then goes with the message all the same, with no address. */
const isFinal = (error: unknown): boolean =>
  error instanceof ChatApiError &&
  ((error.status >= 400 && error.status < 500 && error.status !== 429) || Boolean(error.details?.zernioPage));

/** The file itself is wrong. Any other no can change, such as the rights of the connection: Retry asks Zernio again. */
const isNoFile = (error: unknown): boolean => error instanceof ChatApiError && [400, 413, 415].includes(error.status);

const steps = { startUpload, putFile, completeUpload, stillOf };

/** The files of the message box. Each change makes a new list, so React sees it. */
export class DraftFiles {
  private list: DraftFile[] = [];
  private readonly listeners = new Set<() => void>();
  private readonly running = new Map<string, AbortController>();
  private readonly line: string[] = [];
  private readonly stills = new Map<string, Promise<void>>();

  constructor(private readonly calls: typeof steps = steps) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly read = (): DraftFile[] => this.list;

  private set(list: DraftFile[]): void {
    this.list = list;
    for (const listener of this.listeners) listener();
  }
  private change(id: string, change: Partial<DraftFile>): void {
    if (this.list.some((file) => file.id === id)) this.set(this.list.map((file) => (file.id === id ? { ...file, ...change } : file)));
  }

  /** Takes the files that a message can have, and says why the others are not there. */
  add(files: File[]): string | null {
    let refusal: string | null = null;
    const taken: DraftFile[] = [];
    for (const file of files) {
      const type = typeOfFile(file);
      const why =
        chatFileRefusal({ type, size: file.size }) ??
        (this.list.length + taken.length >= CHAT_FILES_PER_MESSAGE ? `A message takes at most ${CHAT_FILES_PER_MESSAGE} files.` : null);
      if (why) {
        refusal ??= files.length > 1 ? `${file.name}: ${why}` : why;
        continue;
      }
      taken.push({
        id: newDatabaseId(),
        file,
        name: file.name,
        type,
        preview: isVideoType(type) ? null : URL.createObjectURL(file),
        still: null,
        state: 'sending',
        progress: 0,
        error: null,
        canRetry: false,
        upload: null,
      });
    }
    if (taken.length === 0) return refusal;
    this.set([...this.list, ...taken]);
    for (const { id, type, file } of taken) {
      if (isVideoType(type)) this.stills.set(id, this.takeStill(id, file));
      this.line.push(id);
    }
    this.next();
    return refusal;
  }

  /** The still of a video: what the chat keeps of it, so the file is ready only with it, or when there is none. */
  private async takeStill(id: string, file: File): Promise<void> {
    const still = await this.calls.stillOf(file).catch(() => null);
    if (!still || !this.list.some((one) => one.id === id)) return;
    this.change(id, { still: new File([still], file.name, { type: still.type }), preview: URL.createObjectURL(still) });
  }

  retry(id: string): void {
    this.change(id, { state: 'sending', progress: 0, error: null, canRetry: false });
    this.line.push(id);
    this.next();
  }

  private next(): void {
    while (this.running.size < AT_ONCE && this.line.length > 0) {
      const file = this.list.find(({ id }) => id === this.line[0]);
      this.line.shift();
      if (file) void this.send(file);
    }
  }

  private async send({ id, file, name, type }: DraftFile): Promise<void> {
    const stop = new AbortController();
    this.running.set(id, stop);
    try {
      const link = await this.calls.startUpload({ name, type, size: file.size });
      stop.signal.throwIfAborted();
      await this.calls.putFile(link.uploadUrl, file, type, (progress) => this.change(id, { progress }), stop.signal);
      await this.calls.completeUpload(link.id);
      await this.stills.get(id);
      this.change(id, { state: 'ready', progress: 1, upload: link.id });
    } catch (error) {
      // Madison can still look at a picture that Zernio does not take.
      if (isFinal(error) && !isVideoType(type)) this.change(id, { state: 'ready', progress: 1 });
      else this.change(id, { state: 'failed', error: error instanceof Error ? error.message : NOT_SENT, canRetry: !isNoFile(error) });
    } finally {
      this.running.delete(id);
      this.next();
    }
  }

  remove(id: string): void {
    this.running.get(id)?.abort();
    this.stills.delete(id);
    const file = this.list.find((one) => one.id === id);
    if (file?.preview) URL.revokeObjectURL(file.preview);
    this.set(this.list.filter((one) => one !== file));
  }

  /** The message with these files leaves the box. */
  take(files: DraftFile[]): void {
    this.set(this.list.filter(({ id }) => !files.some((file) => file.id === id)));
  }

  /** A message that was refused comes back, before what was added since. */
  restore(files: DraftFile[]): void {
    this.set([...files, ...this.list.filter(({ id }) => !files.some((file) => file.id === id))]);
  }

  /** The page goes away. */
  stop(): void {
    this.line.length = 0;
    for (const one of this.running.values()) one.abort();
  }
}

/** Send waits for these: a file on its way, and a video that failed. A picture that failed can go: Madison sees it, and no ad can use it. */
export const mustWait = (files: DraftFile[]): boolean =>
  files.some(({ state, type }) => state === 'sending' || (state === 'failed' && isVideoType(type)));
