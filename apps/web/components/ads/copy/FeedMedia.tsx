'use client';

import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

import { Play } from '@/components/ui/icons';

import type { AdMedia } from './ad-copy';
import { driveFileOf, type DriveFile } from './drive-file';

const MEDIA_BOX =
  'flex aspect-[1.91/1] flex-col items-center justify-center gap-1 bg-muted p-3 text-center text-xs text-muted-foreground [overflow-wrap:anywhere]';
const WORD = { image: 'Image', video: 'Video' } as const;

/** Opens the file itself, in a page of its own that does not hear where the person comes from. `of`: which one of several, for a screen reader. */
function OpenLink({ media, of }: { media: AdMedia & { url: string }; of: string }) {
  const drive = driveFileOf(media.url);
  const words = drive ? 'Open in Google Drive' : `Open the ${media.kind}`;
  return (
    <a
      href={drive?.page ?? media.url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={of ? `${words}${of}` : undefined}
      className="text-xs text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground"
    >
      {words}
    </a>
  );
}

type Stop = () => void;
/** Stops the player that plays now. */
let stopPlaying: Stop | null = null;

/** One player at a time: the one that starts stops the one before it. */
function startsToPlay(stop: Stop) {
  if (stopPlaying !== stop) stopPlaying?.();
  stopPlaying = stop;
}
const isGone = (stop: Stop) => {
  if (stopPlaying === stop) stopPlaying = null;
};

/** Play, in the middle of a black box or of a picture. The whole box takes the press. */
function PlayButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onPress}
      className="group absolute inset-0 flex items-center justify-center focus-visible:outline-hidden"
    >
      {/* The focus shows on black and on each picture: a white ring between two black ones. */}
      <span className="flex size-12 items-center justify-center rounded-full bg-black/70 text-white group-focus-visible:shadow-[0_0_0_2px_#000,0_0_0_5px_#fff,0_0_0_7px_#000]">
        <Play aria-hidden className="size-5" />
      </span>
    </button>
  );
}

/** A play() that ends so says nothing about the file: another video started first, or the browser wants one more press. */
const NOT_THE_FILE = ['AbortError', 'NotAllowedError'];

/**
 * The browser's own player, with our play button until the first press. Nothing of the file is asked for before it, and the file stops to
 * load when the player goes away. A file can be some hundred megabytes.
 */
export function Player({
  url,
  label,
  playLabel,
  poster,
  onFail,
  onStart,
}: {
  url: string;
  label: string;
  playLabel: string;
  poster?: string;
  onFail: () => void;
  onStart?: () => void;
}) {
  const [started, setStarted] = useState(false);
  const ref = useRef<HTMLVideoElement>(null);
  const pause = useCallback(() => ref.current?.pause(), []);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    video.src = url;
    return () => {
      isGone(pause);
      video.pause();
      // A video that is only taken out of the page goes on to load.
      video.removeAttribute('src');
      video.load();
    };
  }, [url, pause]);
  // The button that had the focus is gone.
  useEffect(() => {
    if (started) ref.current?.focus({ preventScroll: true });
  }, [started]);
  const play = () => {
    setStarted(true);
    onStart?.();
    ref.current?.play().catch((error: unknown) => {
      if (!(error instanceof DOMException && NOT_THE_FILE.includes(error.name))) onFail();
    });
  };
  return (
    <div className="relative">
      <video
        ref={ref}
        controls={started}
        // Not each browser puts the focus on a video by itself.
        tabIndex={started ? 0 : undefined}
        preload="none"
        playsInline
        poster={poster}
        aria-label={label}
        onPlay={() => startsToPlay(pause)}
        // Sound with no picture: the browser does not know how the picture is packed.
        onLoadedMetadata={({ currentTarget }) => {
          if (currentTarget.videoWidth === 0) onFail();
        }}
        onError={onFail}
        className="block max-h-96 w-full bg-black object-contain"
      />
      {started ? null : <PlayButton label={playLabel} onPress={play} />}
    </div>
  );
}

/**
 * Google's own player, in a frame that is there only from the press on play until another video plays. Before the press there is a small
 * picture of the video, or black. Google says in the frame when it cannot show the file, and we do not hear it: so the link to the file is
 * always under it.
 */
function DrivePlayer({ file, of }: { file: DriveFile; of: string }) {
  const [open, setOpen] = useState(false);
  const [shape, setShape] = useState(16 / 9);
  const frame = useRef<HTMLIFrameElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => () => isGone(close), [close]);
  // The button that had the focus is gone.
  useEffect(() => {
    if (open) frame.current?.focus();
  }, [open]);
  return (
    <div className="relative max-h-96 w-full bg-black" style={{ aspectRatio: shape }}>
      {open ? (
        <iframe
          ref={frame}
          title={`Video of the ad${of}`}
          // The player needs both rights. `allow-same-origin` lets it be of its own origin, which is always https://drive.google.com and
          // never ours (`driveFileOf` makes the address), so it cannot reach this page or take these limits away.
          sandbox="allow-scripts allow-same-origin"
          allow="fullscreen; autoplay"
          referrerPolicy="no-referrer"
          src={file.player}
          className="absolute inset-0 size-full"
        />
      ) : (
        <>
          <DrivePicture src={file.picture} onShape={setShape} />
          <PlayButton
            label={`Play the video of the ad${of}`}
            onPress={() => {
              startsToPlay(close);
              setOpen(true);
            }}
          />
        </>
      )}
    </div>
  );
}

/** The first picture of a video of Drive. It gives the box the shape of the video; one that does not load leaves the box black. */
function DrivePicture({ src, onShape }: { src: string; onShape: (shape: number) => void }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
        if (naturalWidth > 0 && naturalHeight > 0) onShape(naturalWidth / naturalHeight);
      }}
      onError={() => setFailed(true)}
      className="absolute inset-0 size-full object-contain"
    />
  );
}

function Shown({ media, of }: { media: AdMedia & { url: string }; of: string }) {
  const [failed, setFailed] = useState(false);
  const drive = driveFileOf(media.url);
  // The browser says only that it failed, and not why: a file that is not shared, a page in place of a file, and a format that it does not
  // know are the same to it.
  if (failed)
    return (
      <div className={MEDIA_BOX}>
        <p>{media.kind === 'video' ? 'This video does not play here.' : 'The picture did not load'}</p>
        <OpenLink media={media} of={of} />
      </div>
    );
  if (media.kind === 'video')
    return (
      <>
        {drive ? (
          <DrivePlayer file={drive} of={of} />
        ) : (
          <Player
            url={media.url}
            label={`Video of the ad${of}`}
            playLabel={`Play the video of the ad${of}`}
            onFail={() => setFailed(true)}
          />
        )}
        <p className="px-3 py-1.5">
          <OpenLink media={media} of={of} />
        </p>
      </>
    );
  return (
    // The picture sits wherever the ad network or the request keeps it, so next/image cannot list its host.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      // Google gives a file of Drive only to its own pages, but a smaller picture of it to each page.
      src={drive?.picture ?? media.url}
      alt={`Picture of the ad${of}`}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="max-h-96 w-full bg-muted object-contain"
    />
  );
}

/** One picture or video. An id says what it is, and an address that the page does not load stays a text. */
function Media({ media, of }: { media: AdMedia | null; of: string }): ReactNode {
  if (!media) return <div className={MEDIA_BOX}>Image or video</div>;
  if (media.url !== undefined) return <Shown key={media.url} media={media} of={of} />;
  if (media.id !== undefined) return <div className={MEDIA_BOX}>{`${WORD[media.kind]} ${media.id} of the ad account`}</div>;
  return (
    <div className={MEDIA_BOX}>
      <p>{WORD[media.kind]}</p>
      {media.text ? <p className="line-clamp-4">{media.text}</p> : null}
    </div>
  );
}

/** The pictures and videos of a feed ad: the only one across the card, or several beside each other, in their order. */
export function FeedMedia({ media }: { media: (AdMedia | null)[] }) {
  if (media.length < 2) return <Media media={media[0] ?? null} of="" />;
  return (
    <ul aria-label="Pictures and videos" className="relative flex items-start gap-2 overflow-x-auto p-2">
      {media.map((one, index) => (
        <li key={index} className="w-4/5 shrink-0 border border-border">
          <Media media={one} of={`, ${index + 1} of ${media.length}`} />
        </li>
      ))}
    </ul>
  );
}
