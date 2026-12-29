import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ApiError } from '../../api/errors';
import { ErrorCodes } from '../../api/error-codes';
import { getDb } from '../../db';
import { madisonState } from '../../db/schema/madison-state';
import { activeWorkspaceId } from '../active-workspace';
import { CHAT_UPLOADS, dropOldUploads, UPLOAD_KEPT_MS } from '../repositories/chat-uploads.repository';
import { BY_RIGHTS } from '../setup/connect-contract';
import { ask } from '../setup/zernio-ask';
import { CHAT_FILE_GONE, type ChatFile, chatFileRefusal, isVideoType, plainFileName } from '@madison/chat-tools';
import { sniffImageType } from './sniff-image-type';

/**
 * The files that a person adds to a message. The browser sends each one straight to Zernio's media storage, with a link that Madison asks
 * for with the workspace's own Zernio connection: the browser never gets that connection, and the file never comes through this server.
 *
 * The server keeps the address that Zernio gave, in a row of `madison_state` for each person, and a message names only the id of an upload.
 * So an address in a message is always one of Zernio, for a file of this person in this workspace. The first message with a file binds it to
 * its chat: no other chat takes it then.
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
export const UPLOADS_PER_HOUR = 100;
/** Zernio's link is good for an hour. A file that waits in the box for longer than this is added again. */
const KEPT_MS = UPLOAD_KEPT_MS;

const recordSchema = z.object({
  at: z.string(),
  name: z.string(),
  type: z.string(),
  size: z.number(),
  /** Zernio's id of the upload and the address of the file, once it gave the link. */
  zernioId: z.string().optional(),
  url: z.string().optional(),
  /** The browser sent the whole file, and Zernio has it. */
  done: z.boolean().optional(),
  /** The chat that has it. Empty: a chat refused it. */
  chat: z.string().optional(),
});
type Upload = z.infer<typeof recordSchema>;

const held = sql`coalesce(${madisonState.pendingFindings}, '{}'::jsonb)`;
const rowOf = (userId: string) =>
  and(eq(madisonState.workspaceId, activeWorkspaceId()), eq(madisonState.customerId, `${CHAT_UPLOADS}${userId}`));

/** Keeps a new upload when the person has room in this hour, in one statement, so that uploads at the same time count each other. */
async function reserve(userId: string, id: string, upload: Upload, now: Date): Promise<boolean> {
  const added = { [id]: JSON.stringify(upload) };
  const oldest = new Date(now.getTime() - KEPT_MS).toISOString();
  const hourAgo = new Date(now.getTime() - HOUR_MS).toISOString();
  const taken = await getDb()
    .insert(madisonState)
    .values({ workspaceId: activeWorkspaceId(), customerId: `${CHAT_UPLOADS}${userId}`, pendingFindings: added })
    .onConflictDoUpdate({
      target: [madisonState.workspaceId, madisonState.customerId],
      set: {
        pendingFindings: sql`(select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from jsonb_each(${held}) where (value #>> '{}')::jsonb ->> 'at' > ${oldest}) || ${JSON.stringify(added)}::jsonb`,
        updatedAt: now,
      },
      setWhere: sql`(select count(*) from jsonb_each_text(${held}) where value::jsonb ->> 'at' > ${hourAgo}) < ${UPLOADS_PER_HOUR}`,
    })
    .returning({ id: madisonState.customerId });
  return taken.length > 0;
}

async function readUploads(userId: string): Promise<Map<string, Upload>> {
  const [row] = await getDb().select({ uploads: madisonState.pendingFindings }).from(madisonState).where(rowOf(userId)).limit(1);
  const since = Date.now() - KEPT_MS;
  const all = Object.entries(row?.uploads ?? {}).map(([id, text]) => [id, recordSchema.parse(JSON.parse(text))] as const);
  return new Map(all.filter(([, { at }]) => Date.parse(at) > since));
}

/**
 * Writes `change` into these uploads and leaves the rest of each as it is, in one statement. `forChat`: only when none of them is another
 * chat's. False: nothing was written.
 */
async function changeUploads(userId: string, ids: string[], change: Partial<Upload>, forChat?: string): Promise<boolean> {
  const list = sql`${JSON.stringify(ids)}::jsonb`;
  const free = sql`not exists (select 1 from jsonb_each_text(${held}) where ${list} ? key and coalesce(value::jsonb ->> 'chat', '') not in ('', ${forChat ?? ''}))`;
  const changed = await getDb()
    .update(madisonState)
    .set({
      pendingFindings: sql`(select jsonb_object_agg(key, case when ${list} ? key then to_jsonb((value::jsonb || ${JSON.stringify(change)}::jsonb)::text) else to_jsonb(value) end) from jsonb_each_text(${held}))`,
    })
    .where(and(rowOf(userId), sql`${held} <> '{}'::jsonb`, ...(forChat ? [free] : [])))
    .returning({ id: madisonState.customerId });
  return changed.length > 0;
}

/** Only https. A test Zernio on this computer has none. */
const webAddress = z.string().refine((text) => {
  if (!URL.canParse(text)) return false;
  const { protocol, username, password } = new URL(text);
  const plain = protocol === 'http:' && (process.env.ZERNIO_URL ?? '').startsWith('http:');
  return (protocol === 'https:' || plain) && !username && !password;
});
const linkSchema = z.object({ id: z.string().min(1).max(200), uploadUrl: webAddress, url: webAddress });

/** Not a 409: the chat page reads that as a chat that is busy, and sends the message again by itself. */
const gone = (name?: string) =>
  new ApiError({ code: ErrorCodes.INVALID_FIELD_VALUE, status: 400, message: name ? `${name}: ${CHAT_FILE_GONE}` : CHAT_FILE_GONE });

/** Zernio refused by rights, and nothing on a page of Madison changes that: one plain sentence at the file. */
function atFile(error: unknown): unknown {
  if (!(error instanceof ApiError)) return error;
  const { reason, zernioPage } = (error.details ?? {}) as { reason?: unknown; zernioPage?: unknown };
  if (reason !== BY_RIGHTS || zernioPage === 'allow' || zernioPage === 'settingsAllow') return error;
  return new ApiError({
    code: error.code,
    status: error.status,
    message: 'Your Zernio connection does not let Madison add this file. Remove it to send your message.',
    details: { reason: BY_RIGHTS },
  });
}

/** Asks Zernio for the link that takes one file. The browser then sends the file there with a PUT and `type` as its Content-Type. */
export async function startChatUpload(
  { userId, name, type, size }: { userId: string; name: string; type: string; size: number },
  now = new Date(),
): Promise<{ id: string; uploadUrl: string }> {
  const refusal = chatFileRefusal({ type, size });
  if (refusal) throw new ApiError({ code: ErrorCodes.INVALID_FIELD_VALUE, status: 400, message: refusal });
  // The daily purge of the cloud looks only at workspaces with a deleted chat.
  await dropOldUploads(getDb(), { workspaceId: activeWorkspaceId(), now });
  const id = randomUUID();
  const upload: Upload = { at: now.toISOString(), name: plainFileName(name), type, size };
  if (!(await reserve(userId, id, upload, now)))
    throw new ApiError({
      code: ErrorCodes.RATE_LIMITED,
      status: 429,
      message: `You added ${UPLOADS_PER_HOUR} files in the last hour. Try again later.`,
    });
  try {
    const link = await ask(
      (zernio) =>
        zernio.request({
          method: 'POST',
          path: '/media/uploads',
          body: { filename: upload.name, contentType: type, size },
          idempotencyKey: id,
          schema: linkSchema,
        }),
      { allMs: 30_000 },
    );
    await changeUploads(userId, [id], { zernioId: link.id, url: link.url });
    return { id, uploadUrl: link.uploadUrl };
  } catch (error) {
    throw atFile(error);
  }
}

/** The browser sent the file: Zernio looks whether it is there. */
export async function completeChatUpload({ userId, id }: { userId: string; id: string }): Promise<void> {
  const upload = (await readUploads(userId)).get(id);
  if (!upload?.zernioId || !upload.url) throw gone();
  if (upload.done) return;
  const { zernioId } = upload;
  try {
    await ask(
      (zernio) =>
        zernio.request({
          method: 'POST',
          path: `/media/uploads/${encodeURIComponent(zernioId)}/complete`,
          schema: z.object({ status: z.literal('completed') }),
        }),
      { allMs: 30_000 },
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404)
      throw new ApiError({ code: ErrorCodes.TEMPORARILY_UNAVAILABLE, status: 503, message: 'The file did not reach Zernio. Try again.' });
    throw atFile(error);
  }
  await changeUploads(userId, [id], { done: true });
}

/** When Zernio removes a file: the folder of its address says it. Null for a folder that Madison does not know. */
export function fileEnds(url: string, at: Date): string | null {
  const path = new URL(url).pathname;
  const days = path.includes('/transient-media/temp/') ? 1 : /^\/(?:[^/]+\/)?temp\//.test(path) ? 7 : null;
  return days === null ? null : new Date(at.getTime() + days * DAY_MS).toISOString();
}

/** A file of a message as the browser names it: an upload of this person, or a picture that Zernio did not take. `kept`: an image of the message shows it. */
export const sentFileSchema = z.object({
  upload: z.uuid().nullable(),
  name: z.string().max(1000),
  kept: z.boolean(),
});
export type SentFile = z.infer<typeof sentFileSchema>;

/**
 * The files of a message, from what the server knows of each upload, never from the browser's words for it. `images` and `stills` are in the
 * order of the files: each picture has its image, and a video has a still or none.
 */
export async function filesOfMessage({
  userId,
  sessionId,
  sent,
  images,
  stills,
}: {
  userId: string;
  sessionId: string;
  sent: SentFile[];
  images: Buffer[];
  stills: Buffer[];
}): Promise<ChatFile[]> {
  if (sent.length === 0) return [];
  const uploads = sent.some(({ upload }) => upload) ? await readUploads(userId) : new Map<string, Upload>();
  const wrong = () =>
    new ApiError({ code: ErrorCodes.INVALID_FIELD_VALUE, status: 400, message: 'The files of this message are not valid.' });
  let pictures = 0;
  let videos = 0;
  const files = sent.map(({ upload: id, name, kept }): ChatFile => {
    if (id === null) {
      const bytes = images[pictures];
      const type = bytes && sniffImageType(bytes);
      if (!kept || !type) throw wrong();
      return { name: plainFileName(name), type, size: bytes.length, url: null, until: null, image: pictures++ };
    }
    const upload = uploads.get(id);
    if (!upload?.done || !upload.url || (upload.chat && upload.chat !== sessionId))
      throw gone(sent.length > 1 ? (upload?.name ?? plainFileName(name)) : undefined);
    const video = isVideoType(upload.type);
    if (!video && !kept) throw wrong();
    const image = !kept ? null : video ? images.length + videos++ : pictures++;
    return {
      name: upload.name,
      type: upload.type,
      size: upload.size,
      url: upload.url,
      until: fileEnds(upload.url, new Date(upload.at)),
      image,
    };
  });
  if (pictures !== images.length || videos !== stills.length) throw wrong();
  const ids = sent.flatMap(({ upload }) => upload ?? []);
  // Another chat can have taken one of them since the read.
  if (ids.length > 0 && !(await changeUploads(userId, ids, { chat: sessionId }, sessionId))) throw gone();
  return files;
}

/** Sends a message with its files. When it is refused, no chat has them: the person can send them in another one. */
export async function withFilesOfMessage<T>(
  message: Parameters<typeof filesOfMessage>[0],
  send: (files: ChatFile[]) => Promise<T>,
): Promise<T> {
  const files = await filesOfMessage(message);
  try {
    return await send(files);
  } catch (error) {
    const ids = message.sent.flatMap(({ upload }) => upload ?? []);
    if (ids.length > 0) await changeUploads(message.userId, ids, { chat: '' }, message.sessionId).catch(() => false);
    throw error;
  }
}
