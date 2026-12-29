'use client';

import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Copy, Info, SquareCheck } from '@/components/ui/icons';

/**
 * The ways on from the browser inside another app, where the login of an ad platform cannot end: copy the address of the page for the
 * real browser, or start the login here all the same (`onConnect`). An address that the browser does not copy is shown, to copy by hand.
 * `takesFocus`: they take the place of the button that the person pressed.
 */
export function ElsewhereActions({ address, onConnect, takesFocus }: { address: string; onConnect?: () => void; takesFocus?: boolean }) {
  const [copy, setCopy] = useState<'copied' | 'refused' | null>(null);
  useEffect(() => {
    if (copy !== 'copied') return undefined;
    const timer = setTimeout(() => setCopy(null), 2_000);
    return () => clearTimeout(timer);
  }, [copy]);
  const copyLink = async () => {
    try {
      // Some of these browsers have no clipboard at all.
      await navigator.clipboard.writeText(address);
      setCopy('copied');
    } catch {
      setCopy('refused');
    }
  };
  const copied = copy === 'copied';
  return (
    <>
      <Button type="button" size="sm" variant="outline" autoFocus={takesFocus} onClick={() => void copyLink()}>
        {copied ? <SquareCheck aria-hidden /> : <Copy aria-hidden />}
        {copied ? 'Link copied' : 'Copy link'}
      </Button>
      {onConnect ? (
        <Button type="button" size="inline" variant="link" className="text-sm" onClick={onConnect}>
          Try here anyway
        </Button>
      ) : null}
      <div role="status" className="min-w-0 basis-full empty:hidden">
        {copy === 'refused' ? (
          <code className="block w-fit max-w-full rounded-sm bg-muted px-2 py-1.5 font-mono text-xs text-foreground select-all [overflow-wrap:anywhere]">
            {address}
          </code>
        ) : null}
      </div>
    </>
  );
}

/** On the row of an ad platform: in which browser to open Madison, and the ways on. */
export function OpenElsewhere({ children, ...actions }: { children: string; address: string; onConnect?: () => void }) {
  return (
    <Callout icon={Info} className="look-v2:text-foreground">
      <p role="alert">{children}</p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-2">
        <ElsewhereActions {...actions} />
      </div>
    </Callout>
  );
}
