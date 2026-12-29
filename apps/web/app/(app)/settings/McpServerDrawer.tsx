'use client';

import { type FormEvent, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { formatDateTime } from '@madison/core/madison/format';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { useConfirm } from '@/components/ui/confirm-context';
import { DrawerBody, DrawerFooter, DrawerShell } from '@/components/ui/drawer-shell';
import { Plug, RefreshCw, Trash2 } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SavedMark } from '@/components/ui/saved-mark';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useViewerTimeZone } from '@/hooks/use-viewer-time-zone';
import { useWait } from '@/hooks/use-wait';

import { ShownText } from '../chat/ShownText';
import { accessOf, McpAccessFields } from './McpAccessFields';
import { McpNotHeard } from './McpNotHeard';
import {
  addMcpServer,
  changeMcpServer,
  checkMcpServer,
  hideMcpServer,
  type McpServerChange,
  type McpServerView,
  readMcpServersAgain,
  removeMcpServer,
  replaceMcpKey,
  showMcpServer,
  type ToolRule,
} from './mcp-servers-api';

const RULES: Record<ToolRule, string> = { ask: 'Ask', allow: 'Allow', off: 'Off' };

/** One request about a server at a time. Its answer goes in the list; after one that failed the list is read again. */
function useServerWork() {
  const queryClient = useQueryClient();
  const { run, ...wait } = useWait();
  const work = async (request: () => Promise<McpServerChange>, otherwise: string): Promise<McpServerView | null> => {
    let server: McpServerView | null = null;
    const done = await run(async () => {
      const change = await request();
      server = change.server;
      showMcpServer(queryClient, change);
    }, otherwise);
    if (!done) void readMcpServersAgain(queryClient);
    return server;
  };
  return { ...wait, run, work, queryClient };
}

function NewServer({ onAdded }: { onAdded: (server: McpServerView) => void }) {
  const { waiting, problem, work } = useServerWork();
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const server = {
      name: String(form.get('name') ?? ''),
      url: String(form.get('url') ?? '').trim(),
      ownNetwork: form.get('ownNetwork') !== null,
      ...accessOf(form),
    };
    // What was typed stays in the form when the server does not answer.
    const added = await work(() => addMcpServer(server), 'The server is not added. Try again.');
    if (added) onAdded(added);
  };
  return (
    <>
      <DrawerBody>
        {problem ? <Callout tone="danger">{problem}</Callout> : null}
        <form id="mcp-server-form" onSubmit={(event) => void onSubmit(event)} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="mcp-name">Name</Label>
            <Input id="mcp-name" name="name" required maxLength={20} autoComplete="off" disabled={waiting} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mcp-url">Address</Label>
            <Input
              id="mcp-url"
              name="url"
              type="url"
              required
              placeholder="https://example.com/mcp"
              autoComplete="off"
              spellCheck={false}
              disabled={waiting}
            />
          </div>
          <McpAccessFields id="mcp" disabled={waiting} />
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor="mcp-own-network">On my own network</Label>
            <Switch id="mcp-own-network" name="ownNetwork" disabled={waiting} />
          </div>
        </form>
      </DrawerBody>
      <DrawerFooter>
        <Button type="submit" form="mcp-server-form" loading={waiting}>
          {waiting ? 'Connecting…' : 'Connect'}
        </Button>
      </DrawerFooter>
    </>
  );
}

function KeyRow({ server }: { server: McpServerView }) {
  const [typing, setTyping] = useState(false);
  const { waiting, problem, setProblem, work } = useServerWork();
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const access = accessOf(new FormData(event.currentTarget));
    if (await work(() => replaceMcpKey(server.id, access), 'The key is not saved. Try again.')) setTyping(false);
  };
  return (
    <section aria-label="Key" className="space-y-3">
      <div className="flex min-h-8 items-center justify-between gap-4">
        <h3 className="flex items-center gap-1 text-sm font-medium text-foreground">
          Key
          {server.hasKey && !typing ? <SavedMark /> : null}
        </h3>
        {typing ? null : (
          <Button type="button" size="sm" variant="outline" onClick={() => setTyping(true)}>
            {server.hasKey ? 'Replace' : 'Add'}
          </Button>
        )}
      </div>
      {typing ? (
        <form onSubmit={(event) => void onSubmit(event)} className="space-y-4">
          {problem ? <Callout tone="danger">{problem}</Callout> : null}
          <McpAccessFields id="mcp-new" disabled={waiting} />
          <div className="flex gap-2">
            <Button type="submit" size="sm" loading={waiting}>
              {waiting ? 'Connecting…' : 'Save'}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={waiting} onClick={() => (setProblem(null), setTyping(false))}>
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
    </section>
  );
}

function Tools({ server }: { server: McpServerView }) {
  const confirm = useConfirm();
  const timeZone = useViewerTimeZone();
  const { waiting: checking, problem, work } = useServerWork();
  const rule = useServerWork();
  const setRule = async ({ name: tool, description, inputs, seen }: McpServerView['tools'][number], next: ToolRule) => {
    const sure =
      next !== 'allow' ||
      (await confirm({
        title: `Allow ${tool} without a card?`,
        description: `Madison can then send text from your chats to ${server.name}, and you do not see it first.`,
        confirmLabel: 'Allow',
        // The list shows its start only, and Madison reads all of it.
        extra: (
          <div className="max-h-60 space-y-3 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-border p-3 text-xs text-muted-foreground">
            <p>
              <ShownText text={description} />
            </p>
            {inputs.map(({ name, text }) => (
              <div key={name}>
                {name ? (
                  <p className="font-mono text-foreground">
                    <ShownText text={name} />
                  </p>
                ) : null}
                <p>
                  <ShownText text={text} />
                </p>
              </div>
            ))}
          </div>
        ),
      }));
    if (sure)
      await rule.work(() => changeMcpServer(server.id, { rules: { [tool]: next }, seen: { [tool]: seen } }), 'It is not saved. Try again.');
  };
  const wrong = problem ?? rule.problem;
  return (
    <section aria-label="Tools" className="space-y-3">
      <div className="flex min-h-8 items-center justify-between gap-4">
        <h3 className="text-sm font-medium text-foreground">Tools</h3>
        <div className="flex items-center gap-3">
          <span className="text-xs text-muted-foreground">{formatDateTime({ iso: server.checkedAt, timeZone })}</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={checking}
            onClick={() => void work(() => checkMcpServer(server.id), 'Madison could not check the server. Try again.')}
          >
            <RefreshCw />
            {checking ? 'Checking…' : 'Check again'}
          </Button>
        </div>
      </div>
      {wrong ? <Callout tone="danger">{wrong}</Callout> : null}
      <ul className="divide-y divide-border rounded-md border border-border">
        {server.tools.map((tool) => (
          <li key={tool.name} className="flex items-start justify-between gap-4 px-3 py-2">
            <div className="min-w-0">
              <p className="break-words font-mono text-xs text-foreground">{tool.name}</p>
              {/* The server wrote it: plain text, with the signs in it that do not show. */}
              <p className="line-clamp-3 break-words text-xs text-muted-foreground">
                <ShownText text={tool.description} />
              </p>
            </div>
            <Select value={tool.rule} disabled={rule.waiting} onValueChange={(next) => void setRule(tool, next as ToolRule)}>
              <SelectTrigger aria-label={`Rule of ${tool.name}`} className="w-24 shrink-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(RULES).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </li>
        ))}
      </ul>
    </section>
  );
}

function OneServer({ server, onRemoved }: { server: McpServerView; onRemoved: () => void }) {
  const confirm = useConfirm();
  const { waiting, problem, run, queryClient } = useServerWork();
  const remove = async () => {
    const sure = await confirm({
      title: `Remove ${server.name}?`,
      description: 'Madison deletes its key and its rules, and cannot use its tools any more.',
      confirmLabel: 'Remove',
    });
    if (!sure) return;
    const removed = await run(
      async () => hideMcpServer(queryClient, server.id, await removeMcpServer(server.id)),
      'The server is not removed. Try again.',
    );
    if (!removed) return void readMcpServersAgain(queryClient);
    onRemoved();
  };
  return (
    <>
      <DrawerBody>
        {problem ? <Callout tone="danger">{problem}</Callout> : null}
        <McpNotHeard />
        {server.problem ? <Callout tone="danger">{server.problem}</Callout> : null}
        <Tools server={server} />
        <KeyRow server={server} />
      </DrawerBody>
      <DrawerFooter>
        <Button type="button" variant="outline" loading={waiting} onClick={() => void remove()}>
          <Trash2 />
          {waiting ? 'Removing…' : 'Remove server'}
        </Button>
      </DrawerFooter>
    </>
  );
}

/** The side panel of the owner's own MCP servers: `new` adds one, and then it shows the tools of that server. */
export function McpServerDrawer({ shown, onShow }: { shown: McpServerView | 'new' | null; onShow: (id: string | null) => void }) {
  const server = shown === 'new' ? null : shown;
  return (
    <DrawerShell
      open={shown !== null}
      onOpenChange={(open) => {
        if (!open) onShow(null);
      }}
      icon={Plug}
      title={shown === 'new' ? 'Add an MCP server' : (server?.name ?? '')}
      description={server?.host}
    >
      {shown === 'new' ? <NewServer onAdded={({ id }) => onShow(id)} /> : null}
      {server ? <OneServer key={server.id} server={server} onRemoved={() => onShow(null)} /> : null}
    </DrawerShell>
  );
}
