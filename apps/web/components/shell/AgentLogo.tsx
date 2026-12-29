import { cn } from '@/libs/utils/cn';

import { BrandArt } from './MadisonMark';

type Agent = 'claude' | 'gemini' | 'openai' | 'openrouter';

/** An AI agent's square mark from `public/agent-logos`, in the text colour. */
function AgentLogo({ agent, className }: { agent: Agent; className?: string }) {
  return <BrandArt src={`/agent-logos/${agent}.svg`} ratio={1} className={className} />;
}

const PROVIDER_MARKS = { claude: 'claude', codex: 'openai', gemini: 'gemini', openrouter: 'openrouter' } as const;

/** A model provider's mark, 16 px, before its name. OpenAI's file has its clear space in it (half of its width), so it is drawn larger. */
export function ProviderLogo({ provider, className }: { provider: keyof typeof PROVIDER_MARKS; className?: string }) {
  return <AgentLogo agent={PROVIDER_MARKS[provider]} className={cn(provider === 'codex' ? 'h-4 scale-190' : 'h-4', className)} />;
}

export function ClaudeLogo({ className }: { className?: string }) {
  return <AgentLogo agent="claude" className={className} />;
}
