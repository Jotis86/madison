'use client';

import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';

import { type ModelErrorKind, modelErrorText, ownerText } from '@madison/errors';
import { modelName } from '@madison/core/madison/providers/chat-models';
import {
  OPENROUTER_DEFAULT_MODEL,
  OPENROUTER_MODELS,
  openRouterModelProblem,
  openRouterPageOf,
} from '@madison/core/madison/providers/openrouter';
import { MODEL_SETTINGS, PROVIDER_LABELS } from '@madison/core/madison/providers/providers';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Check } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { WaitStatus } from '@/components/ui/wait-status';
import { useWait } from '@/hooks/use-wait';

import { askOpenRouterModel, type ModelStatus, providerState } from './model-api';

/** No model has this id: it opens the field for one. */
const OTHER = 'other';
/** The test asks the model some questions with tools: a slow model needs more than one minute. */
const SLOW_TEST_MS = 60 * 1000;

type Test = NonNullable<NonNullable<ModelStatus['openRouter']>['test']>;

/** The chosen model of OpenRouter: the list of the tested ones, any other by its id, and the state of its tool test. */
export function OpenRouterModel({
  model,
  busy,
  save,
  onChange,
}: {
  model: ModelStatus;
  busy: boolean;
  /** Stores the model as the choice. */
  save: (id: string) => Promise<boolean>;
  onChange: (model: ModelStatus) => void;
}) {
  const [open, setOpen] = useState(false);
  const [typing, setTyping] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { agent } = model;
  const fixed = agent?.modelFrom === 'settings';
  const inSettings = agent?.chosenFrom === 'settings';
  const stored = model.choice.provider === 'openrouter' ? model.choice.model : null;
  const chosen = (fixed ? agent.model : stored) ?? OPENROUTER_DEFAULT_MODEL;
  const isListed = OPENROUTER_MODELS.some(({ id }) => id === chosen);
  const locked = busy || inSettings || fixed || !model.canStore;

  const pick = (id: string) => {
    setProblem(null);
    setTyping(id === OTHER);
    if (id !== OTHER && id !== chosen) void save(id);
  };
  const saveTyped = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const typed = String(new FormData(event.currentTarget).get('model') ?? '').trim();
    const wrong = openRouterModelProblem(typed);
    setProblem(wrong);
    if (!wrong) void save(typed).then((saved) => saved && setTyping(false));
  };
  // A test of the model from before this choice says nothing of the one that is shown.
  const test = model.openRouter?.test?.model === chosen ? model.openRouter.test : null;
  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <Label htmlFor="openrouter-model">Model</Label>
        <Select value={typing ? OTHER : chosen} onValueChange={pick} open={open} onOpenChange={setOpen} disabled={locked}>
          <SelectTrigger id="openrouter-model" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {isListed ? null : <SelectItem value={chosen}>{chosen}</SelectItem>}
            {OPENROUTER_MODELS.map(({ id, name }) => (
              <SelectItem key={id} value={id}>
                {name}
              </SelectItem>
            ))}
            <SelectItem value={OTHER}>Other model…</SelectItem>
          </SelectContent>
        </Select>
        {typing ? (
          <form onSubmit={saveTyped} className="flex flex-wrap gap-2">
            <Input
              name="model"
              aria-label="Model id"
              autoComplete="off"
              autoFocus
              spellCheck={false}
              placeholder="company/model"
              disabled={locked}
              required
              className="min-w-0 flex-1 basis-40"
            />
            <Button type="submit" variant="outline" disabled={locked}>
              Save
            </Button>
          </form>
        ) : null}
        {problem ? <Callout tone="danger">{problem}</Callout> : null}
        {fixed ? (
          <p className="text-sm text-muted-foreground">
            <span className="font-mono">{MODEL_SETTINGS.openrouter}</span> in Madison&apos;s .env sets the model, and it wins.
          </p>
        ) : null}
      </div>
      {test && !typing ? (
        <ToolTest key={test.model} test={test} model={model} onChooseOther={locked ? null : () => setOpen(true)} onChange={onChange} />
      ) : null}
    </div>
  );
}

/** What runs until the chosen model does, or null when that one runs already. */
function runsUntilThen(test: Test, model: ModelStatus): string | null {
  const { chosen, running } = providerState(model);
  if (running !== chosen) return PROVIDER_LABELS[running];
  return test.runs && test.runs !== test.model ? modelName(test.runs) : null;
}

function ToolTest({
  test,
  model,
  onChooseOther,
  onChange,
}: {
  test: Test;
  model: ModelStatus;
  /** Null where the settings (`.env`) name the model. */
  onChooseOther: (() => void) | null;
  onChange: (model: ModelStatus) => void;
}) {
  const { waiting, problem, run } = useWait();
  const ask = (action: 'test' | 'read-only') =>
    void run(async () => onChange(await askOpenRouterModel(action, test.model)), 'Madison did not take this. Try again.');
  // Back from the page of OpenRouter where the person ended the reason: the test runs again by itself.
  const left = useRef(false);
  const askAgain = useRef(() => ask('test'));
  useEffect(() => {
    askAgain.current = () => ask('test');
  });
  useEffect(() => {
    const back = () => {
      if (!left.current || document.visibilityState === 'hidden') return;
      left.current = false;
      askAgain.current();
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, []);

  const name = modelName(test.model);
  const other = runsUntilThen(test, model);
  if (test.state === 'running')
    return (
      <WaitStatus
        text={`Testing ${name}…${other ? ` ${other} runs until then.` : ''}`}
        slowMs={SLOW_TEST_MS}
        slowText="The test takes longer than usual."
      />
    );
  if (test.state === 'passed')
    return other ? null : (
      <p role="status" className="flex items-center gap-1 text-sm font-medium text-foreground">
        <Check aria-hidden className="size-4 shrink-0" />
        Ready
      </p>
    );

  const button = (words: string, onClick: () => void) => (
    <Button type="button" size="sm" variant="outline" disabled={waiting} onClick={onClick}>
      {words}
    </Button>
  );
  const chooseOther = onChooseOther ? button('Choose another model', onChooseOther) : null;
  const again = button('Test again', () => ask('test'));
  const say = (words: string, actions: ReactNode, tone: 'neutral' | 'warning' = 'warning') => (
    <div className="space-y-2">
      <Callout tone={tone} role="status" actionBelow action={<div className="flex flex-wrap gap-x-3 gap-y-2 pt-1">{actions}</div>}>
        {words}
      </Callout>
      {problem ? <Callout tone="danger">{problem}</Callout> : null}
    </div>
  );
  if (test.state === 'read_only' || (test.state === 'failed' && !other))
    return say(
      `${name} did not pass the test. It reads and answers, but it cannot change ads.`,
      <>
        {chooseOther}
        {again}
      </>,
      'neutral',
    );
  if (test.state === 'failed')
    return say(
      `${name} cannot change ads: it did not pass the test. It can read and answer.`,
      <>
        {chooseOther}
        {button('Use it to read only', () => ask('read-only'))}
      </>,
    );
  const page = openRouterPageOf(test.reason);
  return say(
    (test.reason === 'model' ? openRouterModelProblem(test.model) : null) ??
      ownerText(modelErrorText({ provider: 'openrouter', kind: (test.reason ?? 'other') as ModelErrorKind, run: 'draft' }), { at: 'key' }),
    <>
      {page ? (
        <Button asChild size="sm" variant="outline">
          <a href={page.href} target="_blank" rel="noopener noreferrer" onClick={() => (left.current = true)}>
            {page.label}
          </a>
        </Button>
      ) : null}
      {test.reason === 'model' ? chooseOther : null}
      {again}
    </>,
  );
}
