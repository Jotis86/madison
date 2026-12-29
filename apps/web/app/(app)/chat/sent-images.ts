import type { MessageDraft } from './chat-api';

/**
 * What this browser tab sent, by message id, with object URLs of its images: this tab can show them at once and send them again (a
 * message to retry). After a reload the chat shows the images that Madison kept, from her route. The URLs deliberately live (unrevoked)
 * as long as the page does.
 */
const sentByMessage = new Map<string, { draft: MessageDraft; previews: string[] }>();

export function rememberSent(messageId: string, draft: MessageDraft): void {
  const kept = [...draft.images, ...(draft.stills ?? [])];
  if (kept.length + (draft.files?.length ?? 0) > 0)
    sentByMessage.set(messageId, { draft, previews: kept.map((image) => URL.createObjectURL(image)) });
}

/** For a message the service refused: its previews will never be shown, so they are released. */
export function forgetSent(messageId: string): void {
  for (const preview of sentByMessage.get(messageId)?.previews ?? []) URL.revokeObjectURL(preview);
  sentByMessage.delete(messageId);
}

/** The images and files of a sent message again; none when another tab, or this one before a reload, sent it. */
export function sentAgain(messageId: string): Omit<MessageDraft, 'text'> {
  const { images = [], files, stills } = sentByMessage.get(messageId)?.draft ?? {};
  return { images, ...(files ? { files, stills } : {}) };
}

/** The images of the message, then the stills of its videos, as the server numbers them too. */
export const sentImagePreviews = (messageId: string): string[] => sentByMessage.get(messageId)?.previews ?? [];
