'use client';

import { isVideoType } from '@madison/chat-tools';
import { ImageIcon, VideoIcon, XIcon } from '@/components/ui/icons';
import { PromptInputHeader } from '@/components/ai-elements/prompt-input';
import { Button } from '@/components/ui/button';
import { ErrorMark } from '@/components/ui/marks';
import { cn } from '@/libs/utils/cn';
import type { DraftFile } from './draft-files';

function AttachedFile({ file, onRemove, onRetry }: { file: DraftFile; onRemove: () => void; onRetry: () => void }) {
  const { name, preview, state, progress, error } = file;
  const Icon = isVideoType(file.type) ? VideoIcon : ImageIcon;
  const percent = Math.floor(progress * 100);
  return (
    <div
      className={cn(
        'relative flex min-w-0 max-w-full items-center gap-1.5 overflow-hidden rounded-md border border-border px-1.5 text-sm font-medium text-foreground',
        state === 'failed' ? 'w-full flex-wrap py-1' : 'h-9',
      )}
    >
      <span className="flex size-6 shrink-0 items-center justify-center overflow-hidden rounded bg-muted">
        {preview ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={preview} alt="" className="size-full object-cover" />
        ) : (
          <Icon aria-hidden className="size-3.5 text-muted-foreground" />
        )}
      </span>
      <span title={name} className="min-w-0 max-w-[12rem] truncate">
        {name}
      </span>
      {state === 'sending' ? (
        <>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{percent}%</span>
          <span
            role="progressbar"
            aria-label={name}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="absolute bottom-0 left-0 h-0.5 bg-foreground transition-[width]"
            style={{ width: `${percent}%` }}
          />
        </>
      ) : null}
      <span className={cn('flex shrink-0 items-center', state === 'failed' && 'ml-auto')}>
        {state === 'failed' && file.canRetry ? (
          <Button type="button" variant="ghost" size="sm" className="h-7 px-2 look-v2:h-7" aria-label={`Retry ${name}`} onClick={onRetry}>
            Retry
          </Button>
        ) : null}
        <Button type="button" variant="ghost" size="icon-xs" aria-label={`Remove ${name}`} onClick={onRemove}>
          <XIcon />
        </Button>
      </span>
      {error ? (
        <p role="alert" className="w-full break-words text-xs font-normal text-foreground">
          <ErrorMark />
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** The files of the message that a person writes: how far each one is, and what went wrong. */
export function AttachedFiles({
  files,
  onRemove,
  onRetry,
}: {
  files: DraftFile[];
  onRemove: (id: string) => void;
  onRetry: (id: string) => void;
}) {
  if (files.length === 0) return null;
  return (
    <PromptInputHeader>
      <div role="group" aria-label="Assets" className="flex max-h-44 w-full flex-wrap gap-2 overflow-y-auto">
        {files.map((file) => (
          <AttachedFile key={file.id} file={file} onRemove={() => onRemove(file.id)} onRetry={() => onRetry(file.id)} />
        ))}
      </div>
    </PromptInputHeader>
  );
}
