'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { toast } from '@/components/ui/sonner';

import { setAgentHeard, tellAgentAgain, useAgentHeard } from './mcp-servers-api';

/** After a change that is stored, and that the agent service did not take: a server that is off or removed still works there. */
export function McpNotHeard({ className }: { className?: string }) {
  const queryClient = useQueryClient();
  const heard = useAgentHeard();
  const again = useMutation({
    mutationFn: tellAgentAgain,
    onSuccess: (change) => setAgentHeard(queryClient, change),
    onError: (error) => toast.error(error instanceof Error ? error.message : 'That did not work. Try again.'),
  });
  if (heard) return null;
  return (
    <div className={className}>
      <Callout
        tone="danger"
        actionBelow
        action={
          <Button type="button" size="sm" variant="outline" disabled={again.isPending} onClick={() => again.mutate()}>
            {again.isPending ? 'Trying…' : 'Try again'}
          </Button>
        }
      >
        Your change is saved, but Madison&apos;s agent did not hear of it. For some minutes it can work as before.
      </Callout>
    </div>
  );
}
