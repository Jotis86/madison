'use client';

import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Plus, X } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import type { McpAccess } from './mcp-servers-api';

const HEADERS_MAX = 5;

/** The key and headers from the form, as they are when it is sent. The page keeps none of them. */
export function accessOf(form: FormData): McpAccess {
  const values = form.getAll('header-value').map(String);
  const headers = form.getAll('header-name').map((name, index) => [String(name).trim(), values[index]?.trim() ?? ''] as const);
  return { key: String(form.get('key') ?? '').trim(), headers: Object.fromEntries(headers.filter(([name]) => name !== '')) };
}

/** How Madison signs in at a server: a key, and more headers for a server that wants them. */
export function McpAccessFields({ id, disabled }: { id: string; disabled: boolean }) {
  const [rows, setRows] = useState<number[]>([]);
  return (
    <>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-key`}>Key (optional)</Label>
        <Input id={`${id}-key`} name="key" type="password" autoComplete="off" spellCheck={false} disabled={disabled} />
      </div>
      {rows.map((row, index) => (
        <div key={row} role="group" aria-label={`Header ${index + 1}`} className="flex items-end gap-2">
          <div className="min-w-0 flex-1 space-y-1.5">
            <Label htmlFor={`${id}-name-${row}`}>Header</Label>
            <Input id={`${id}-name-${row}`} name="header-name" required autoComplete="off" spellCheck={false} disabled={disabled} />
          </div>
          <div className="min-w-0 flex-1 space-y-1.5">
            <Label htmlFor={`${id}-value-${row}`}>Value</Label>
            <Input
              id={`${id}-value-${row}`}
              name="header-value"
              type="password"
              required
              autoComplete="off"
              spellCheck={false}
              disabled={disabled}
            />
          </div>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label={`Remove header ${index + 1}`}
            disabled={disabled}
            onClick={() => setRows(rows.filter((other) => other !== row))}
          >
            <X />
          </Button>
        </div>
      ))}
      {rows.length < HEADERS_MAX ? (
        <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => setRows([...rows, (rows.at(-1) ?? 0) + 1])}>
          <Plus />
          Add header
        </Button>
      ) : null}
    </>
  );
}
