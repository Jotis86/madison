import type { ChatFile } from '@madison/core/madison';
import { isVideoType } from '@madison/chat-tools';
import type { MessageDraft } from './chat-api';

/** The files of a message that is on its way, as its event will have them. Their addresses come with the event. */
export function filesOfDraft({ images, files }: MessageDraft): { files?: ChatFile[] } {
  if (!files?.length) return {};
  let pictures = 0;
  let videos = 0;
  return {
    files: files.map(({ name, type, file, still }) => ({
      name,
      type,
      size: file.size,
      url: null,
      until: null,
      image: !isVideoType(type) ? pictures++ : still ? images.length + videos++ : null,
    })),
  };
}
