'use client';

import { useState } from 'react';

import type { ChatFile } from '@madison/core/madison';
import { isVideoType } from '@madison/chat-tools';
import { Player } from '@/components/ads/copy/FeedMedia';
import { mediaAddress } from '@/components/ads/copy/media-address';
import { ImageIcon, VideoIcon } from '@/components/ui/icons';
import { cn } from '@/libs/utils/cn';

const BOX = 'flex h-32 w-full items-center justify-center bg-muted text-muted-foreground';

/** The picture, or the still of a video, that stays with the chat. */
function KeptImage({ src, alt, video }: { src: string | null; alt: string; video: boolean }) {
  const [failed, setFailed] = useState(false);
  const Icon = video ? VideoIcon : ImageIcon;
  if (!src || failed)
    return (
      <div className={BOX}>
        <Icon aria-hidden className="size-5" />
      </div>
    );
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} className="h-32 w-full bg-muted object-contain" />;
}

function SentFile({ file, image }: { file: ChatFile; image: string | null }) {
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  // Read once, so that a player never goes away while the video plays.
  const [ended] = useState(() => file.until !== null && Date.parse(file.until) <= Date.now());
  const video = isVideoType(file.type);
  const url = video ? mediaAddress(file.url) : null;
  const plays = url !== null && !ended && !failed;
  return (
    <li className={cn('min-w-0 overflow-hidden rounded-lg border border-border bg-card', playing && plays && 'col-span-full')}>
      {plays ? (
        <div className={cn('[&_video]:h-32', playing && '[&_video]:h-auto')}>
          <Player
            url={url}
            label={file.name}
            playLabel={`Play ${file.name}`}
            poster={image ?? undefined}
            onStart={() => setPlaying(true)}
            onFail={() => setFailed(true)}
          />
        </div>
      ) : (
        <KeptImage src={image} alt={video ? '' : file.name} video={video} />
      )}
      <p title={file.name} className="truncate px-2 pt-1 text-xs text-foreground last:pb-1">
        {file.name}
      </p>
      {video && !plays && (ended || failed) ? (
        <p className="px-2 pb-1 text-xs text-muted-foreground">
          {ended ? (
            'No longer available'
          ) : (
            <>
              This video does not play here.{' '}
              <a href={url ?? undefined} target="_blank" rel="noopener noreferrer" className="text-foreground underline underline-offset-2">
                Open the video
              </a>
            </>
          )}
        </p>
      ) : null}
    </li>
  );
}

/** The files of a message, in the order of the person. */
export function SentFiles({ files, imageUrl }: { files: ChatFile[]; imageUrl: (index: number) => string | null }) {
  return (
    <ul
      aria-label="Files"
      className={cn('grid w-full gap-2', files.length === 1 ? 'max-w-64 grid-cols-1' : 'grid-cols-2', files.length > 2 && 'sm:grid-cols-3')}
    >
      {files.map((file, index) => (
        <SentFile key={index} file={file} image={file.image === null ? null : imageUrl(file.image)} />
      ))}
    </ul>
  );
}
