import { z } from 'zod';
import { isValidObjectId } from '../../api/database-id';
import { CHAT_FILES_PER_MESSAGE, CHAT_IMAGES_MAX_TOTAL_BYTES } from '@madison/chat-tools';
import type { ReportBlock } from '../chart-spec';
import type { MadisonPlatform } from '../config';
import { MODEL_PROVIDERS } from '../providers/providers';
import type {
  MadisonRoutineKind,
  MadisonRoutineScope,
  MadisonRoutineSchedule,
  MadisonRoutineThread,
} from '../../db/schema/madison-chat-routines';
import { MADISON_CHAT_PERMISSION_MODES, MADISON_CHAT_SESSION_STATUSES } from '../../db/schema/madison-chat-sessions';

const databaseId = (field: string) => z.string().refine(isValidObjectId, { error: `Invalid ${field} format` });

export type { ChatImageType } from './sniff-image-type';
export { CHAT_IMAGES_MAX_TOTAL_BYTES };
export const CHAT_IMAGES_PER_MESSAGE = CHAT_FILES_PER_MESSAGE;
export const CHAT_MESSAGE_MAX_LENGTH = 50_000;
export const chatPermissionModeSchema = z.enum(MADISON_CHAT_PERMISSION_MODES);
/**
 * A provider and one of its models; null is the provider's default. Its form only: `chat/chat-models.ts` checks that it is offered. Wider than
 * the field of Settings (`MODEL_ID_PATTERN`): a model of the agent's `.env` is offered too, such as `claude-opus-5-5[1m]`.
 */
export const chatModelChoiceSchema = z.strictObject({
  provider: z.enum(MODEL_PROVIDERS),
  model: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,199}$/)
    .nullable(),
});

export const agentSessionSchema = z.object({
  id: databaseId('session id'),
  sdkSessionId: z.string().nullable(),
  userEmail: z.string(),
  permissionMode: chatPermissionModeSchema,
  model: z.string().nullable(),
  status: z.enum(MADISON_CHAT_SESSION_STATUSES),
  lastSeq: z.number().int().min(0),
});
export type AgentSession = z.infer<typeof agentSessionSchema>;

/** The body of `POST /sessions/:id/requests/:requestId`, minus the `userEmail` the app adds from the staff session. */
export const chatResolutionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('question'), answers: z.record(z.string().max(2000), z.string().max(4000)) }),
  // shownInput: the tool input the card showed, so the web app can check it before it records an Allow on one of
  // Madison's writes (agent-actions/approvals.ts). It stays in the web app: resolveAgentRequest does not send it on.
  z.object({
    kind: z.literal('permission'),
    decision: z.enum(['allow', 'deny']),
    message: z.string().max(4000).optional(),
    shownInput: z.unknown().optional(),
  }),
  z.object({ kind: z.literal('plan'), decision: z.enum(['approve', 'reject']), feedback: z.string().max(4000).optional() }),
]);
export type ChatResolution = z.infer<typeof chatResolutionSchema>;

export const agentEventSchema = z.object({
  seq: z.number().int().positive(),
  sessionId: databaseId('sessionId'),
  ts: z.iso.datetime({ offset: true }),
  type: z.string().min(1).max(64),
  payload: z.record(z.string(), z.unknown()),
});
export type AgentEvent = z.infer<typeof agentEventSchema>;

export interface ChatQuestion {
  question: string;
  header: string;
  multiSelect: boolean;
  options: Array<{ label: string; description: string }>;
}

export type ChatRequest =
  | { requestId: string; kind: 'question'; toolUseId: string; questions: ChatQuestion[] }
  | {
      requestId: string;
      kind: 'permission';
      toolUseId: string;
      toolName: string;
      input: Record<string, unknown>;
      /** The address of the person that the call acts for. Not on a card of an older version: there it is who sent the last message. */
      actsFor?: string | null;
    }
  | { requestId: string; kind: 'plan'; toolUseId: string; plan: string };

export type ChatContentBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> };

/** A stored event as the admin reads it; live deltas reach the browser with `seq: null` and are never stored. */
export interface ChatEvent {
  seq: number | null;
  sessionId: string;
  ts: string;
  type: string;
  payload: Record<string, unknown>;
}

export interface ChatSession {
  id: string;
  userEmail: string;
  title: string | null;
  status: (typeof MADISON_CHAT_SESSION_STATUSES)[number];
  permissionMode: (typeof MADISON_CHAT_PERMISSION_MODES)[number];
  model: string | null;
  lastSeq: number;
  createdAt: string;
  updatedAt: string;
  routineId: string | null;
  /** Null when no routine opened the chat, or it has been deleted since. */
  routineName: string | null;
  /** How its last turn ended; null when a newer message has no end yet. Only the list of chats has it. */
  lastTurn?: 'success' | 'error' | 'interrupted' | null;
  /** Whether it waits for a person: by its status, or by a card that is open before the status says so. Only the list of chats has it. */
  asks?: boolean;
  /** An ad change that a person confirmed there failed, or its result is unknown, and nobody dismissed it. Only the list of chats has it. */
  adTrouble?: 'failed' | 'unknown' | null;
}

/** A chat in Deleted: staff can restore it until `purgeAt`, when the daily purge removes it for good. `canPurge`: this person may do that now. */
export interface DeletedChatSession extends ChatSession {
  deletedAt: string;
  purgeAt: string;
  canPurge: boolean;
}

/** A report Madison published in a chat, at its latest revision: what the permalink and the drawer show. */
export interface ChatReport {
  id: string;
  sessionId: string;
  title: string;
  summary: string | null;
  blocks: ReportBlock[];
  revision: number;
  createdByEmail: string;
  createdAt: string;
  updatedAt: string;
}

export type ChatRoutineScope = MadisonRoutineScope;
export type ChatRoutineSchedule = MadisonRoutineSchedule;
export type ChatRoutineDates = NonNullable<MadisonRoutineScope['dates']>;

/** A routine in Deleted: `purgeAt` is when the daily purge removes it for good, `canPurge` whether this person may do that now. A restore brings it back paused. */
export interface DeletedChatRoutine extends ChatRoutine {
  deletedAt: string;
  purgeAt: string;
  canPurge: boolean;
}

/**
 * A named prompt any staff member can run on Madison, by hand or on its schedule. A run opens a new conversation named
 * after it, or posts into `threadSessionId` for a `same` routine; a `followup` is a one-off bound to one conversation.
 */
export interface ChatRoutine {
  id: string;
  name: string;
  prompt: string;
  userEmail: string;
  createdAt: string;
  updatedAt: string;
  kind: MadisonRoutineKind;
  scope: ChatRoutineScope | null;
  schedule: ChatRoutineSchedule | null;
  thread: MadisonRoutineThread;
  threadSessionId: string | null;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastSessionId: string | null;
  lastError: string | null;
}

/** A campaign the routine dialog offers for its scope; `name` is null until a sweep has seen it named. */
interface ChatRoutineCampaign {
  customerId: string;
  platform: MadisonPlatform;
  campaignId: string;
  name: string | null;
}

export interface ChatRoutineCampaigns {
  accounts: Array<{ customerId: string; platform: MadisonPlatform }>;
  items: ChatRoutineCampaign[];
}

const chatCommandSchema = z.object({
  name: z.string().min(1),
  kind: z.string(),
  title: z.string(),
  description: z.string(),
  hint: z.string().nullable(),
  group: z.string(),
});

const chatReferenceSchema = z.object({
  ref: z.string().min(1),
  kind: z.string(),
  title: z.string(),
  description: z.string(),
  group: z.string(),
  mediaType: z.string().nullable(),
  /** When it came, for the page to say in the clock of the person who looks. */
  at: z.string().optional(),
  /** The clock of the ad account that its title is about. */
  timeZone: z.string().optional(),
});

/**
 * What madison-agentd's `GET /catalog` answers: what a `/` and an `@` in a message can name. `kind` is skill or tool on a command and
 * asset, skill, knowledge or product on a reference today; it stays a string so a kind the service adds later does not void the catalog.
 */
export const chatCatalogSchema = z.object({ commands: z.array(chatCommandSchema), references: z.array(chatReferenceSchema) });
export type ChatCatalog = z.infer<typeof chatCatalogSchema>;
