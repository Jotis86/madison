'use client';

import { useCallback, useEffect, useState } from 'react';

import { toast } from '@/components/ui/sonner';
import { OPENROUTER_RESULTS, OPENROUTER_RETURN, openRouterResultOf } from '@/libs/setup/openrouter-return';

import { useModelStatus } from './model-api';
import { ModelPanel } from './ModelPanel';

/** A reason that the person has to read stays longer than a "Saved". */
const PROBLEM_MS = 15_000;

/**
 * The way back from the sign-in at OpenRouter (`?openrouter=<result>`), on every page. The address loses it: a reload says nothing. The panel
 * of the model opens again where the person was, while OpenRouter is the choice: the model and its test are there. Settings has its rows
 * for it, and a sign-in for the chats alone has nothing more to do.
 */
export function OpenRouterReturn() {
  const [came, setCame] = useState(false);
  const [closed, setClosed] = useState(false);
  const close = useCallback(() => setClosed(true), []);
  useEffect(() => {
    const url = new URL(window.location.href);
    const result = openRouterResultOf(url.searchParams.get(OPENROUTER_RETURN));
    if (!result) return;
    url.searchParams.delete(OPENROUTER_RETURN);
    window.history.replaceState(window.history.state, '', url);
    const problem = OPENROUTER_RESULTS[result];
    if (problem) toast.error(problem, { duration: PROBLEM_MS });
    else toast.success('OpenRouter is connected.');
    if (url.pathname !== '/settings') setCame(true);
  }, []);
  const { data: model } = useModelStatus({ enabled: came });
  const open = came && !closed && model?.openRouter !== undefined && model.choice.provider === 'openrouter';
  return <ModelPanel open={open} onClose={close} onReady={close} />;
}
