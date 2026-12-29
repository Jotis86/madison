import type { LastCallWord, ModelProviderName } from '@madison/errors';
import type { ChatFile } from '@madison/chat-tools';

/** Today's agent time of a workspace: what its chats and jobs used of the day's hours, all added up. */
export type AgentTime = {
  usedSeconds: number;
  totalSeconds: number;
  /** When a new day's time starts: 00:00 UTC, as ISO. */
  resetsAt: string;
};

/**
 * The last call with a model key that the provider did not take. `savedAt`: when that key was saved (ms), so that a page never shows it
 * beside another key. `at`: when the call was made.
 */
export type RefusedCall = { savedAt: number; word: LastCallWord; at: number };
/** By provider; one whose last call was good, or that never had one, is not there. */
export type RefusedCalls = Partial<Record<ModelProviderName, RefusedCall>>;

/** The last events of a chat, oldest first. */
export type ChatLastEvents = Array<{ type: string; payload: Record<string, unknown> }>;

/**
 * The chat RPC of the Workspace Durable Object (infra/worker/src/index.ts, `WorkspaceObject`), which the cloud web app
 * calls for the chats of the signed-in member's workspace (chat/agent-backend.ts). Both sides use this one type, as
 * `WorkspaceJobRpc` (workspace-job-rpc.ts). Properties, not methods: TypeScript then checks each input one way only.
 *
 * Each call names the workspace, which the object checks against the one it is bound to: the app takes it from the
 * request's workspace (the signed-in member's session), never from the request itself. The chat's own events reach the
 * app through the object's socket (`WorkspaceChatHeaders`), in madison-agentd's event format.
 */
export interface WorkspaceChatRpc {
  sendMessage: (
    workspaceId: string,
    /**
     * `note`: what the app tells the agent with this message. The person does not see it. `onWorkspaceModel`: the person is held to the
     * workspace's model, so a chat with a model of its own follows the workspace from this message on. It keeps its provider. `files`: what the
     * person added, with addresses that the app checked. `stills`: pictures of its videos, kept after the images; the model does not get
     * them.
     */
    message: {
      chatId: string;
      messageId: string;
      text: string;
      images?: Uint8Array[];
      files?: ChatFile[];
      stills?: Uint8Array[];
      note?: string;
      onWorkspaceModel?: boolean;
      userEmail: string;
    },
  ) => Promise<ChatAnswer<{ seq: number }>>;
  /** An image that a person attached to a message (404: not kept). */
  chatImage: (
    workspaceId: string,
    image: { chatId: string; messageId: string; index: number },
  ) => Promise<ChatAnswer<{ mediaType: string; data: Uint8Array }>>;
  answerCard: (
    workspaceId: string,
    answer: { chatId: string; cardId: string; allow: boolean; message?: string; userId: string; userEmail: string },
  ) => Promise<ChatAnswer>;
  /** The person's answers on a question card, by the text of each question. */
  answerQuestion: (
    workspaceId: string,
    answer: { chatId: string; cardId: string; answers: Record<string, string>; userId: string; userEmail: string },
  ) => Promise<ChatAnswer>;
  interruptChat: (workspaceId: string, chatId: string) => Promise<void>;
  /** Staff's answer on a plan card: approved, the chat leaves plan mode and carries the plan out. */
  answerPlan: (
    workspaceId: string,
    answer: { chatId: string; cardId: string; approve: boolean; feedback?: string; userId: string; userEmail: string },
  ) => Promise<ChatAnswer>;
  /** Plan mode on or off, also before the chat's first message. */
  setChatMode: (workspaceId: string, chat: { chatId: string; permissionMode: 'default' | 'plan' }) => Promise<ChatAnswer>;
  /**
   * The provider and the model of a chat from its next message on, also before its first one; `model` null is the provider's default. 409: the
   * chat had a message and runs on another provider.
   */
  setChatModel: (workspaceId: string, chat: { chatId: string; provider: ChatProvider; model: string | null }) => Promise<ChatAnswer>;
  /** Back to just before one of the chat's messages; the seq is that of the `session.rewound` event. */
  rewindChat: (
    workspaceId: string,
    chat: { chatId: string; messageId: string; ifNothingDone?: boolean },
  ) => Promise<ChatAnswer<{ seq: number }>>;
  /** A title for a new chat from its first message: one short model call with the workspace's key of the chat's provider. */
  writeTitle: (workspaceId: string, message: { chatId?: string; text: string }) => Promise<ChatAnswer<{ title: string }>>;
  /** One rule from a person's words, as a draft: `rule` in propose_rule's shape, or `problem` says why there is none. */
  draftRule: (
    workspaceId: string,
    words: { text: string; customerId: string; context: Record<string, unknown> },
  ) => Promise<ChatAnswer<{ draft: { rule: Record<string, unknown>; problem: null } | { rule: null; problem: string } }>>;
  /** A chat moved to Deleted: its turn stops and its cards close; it goes on at its next message once restored. */
  closeChat: (workspaceId: string, chatId: string) => Promise<void>;
  /** `chosen`: the model that a person chose for this chat; null when it follows the workspace. */
  chatRuntime: (
    workspaceId: string,
    chatId: string,
  ) => Promise<{
    runtime: ChatProvider | null;
    newChats: ChatProvider;
    chosen?: { provider: ChatProvider; model: string | null } | null;
  }>;
  purgeChat: (workspaceId: string, chatId: string) => Promise<ChatAnswer>;
  /** Today's agent time of the workspace, for Settings. */
  agentTime: (workspaceId: string) => Promise<ChatAnswer<AgentTime>>;
  /** For Settings: the providers that did not take the last call. */
  refusedCalls: (workspaceId: string) => Promise<RefusedCalls>;
  /** How much the saved sessions of the workspace's chats take, for the scheduler's daily log line. */
  savedHomes: (workspaceId: string) => Promise<SavedHomes>;
  /** Deletes the saved sessions in the folder of older versions, if the object's switch is on (infra/worker/src/old-homes.ts). */
  deleteOldHomes: (workspaceId: string) => Promise<{ on: boolean; deleted: number; done: boolean }>;
  /** The next part of a chat's stored events after `after`, oldest first, for the export of the workspace; empty at the end. */
  chatEvents: (workspaceId: string, chatId: string, after: number) => Promise<StoredChatEvent[]>;
  /** The workspace is deleted: its run and its sandbox stop, and the object's storage goes. Throws when it must be called again. */
  destroyWorkspace: (workspaceId: string) => Promise<void>;
  /** The ad changes this chat staged, from Zernio with the workspace's key: Zernio's status and body as they came. */
  adChanges: (workspaceId: string, chatId: string) => Promise<ZernioReply>;
  /**
   * Staff's decision on one of them; only an owner (`owner`, which the app checked) decides, and only a change of this
   * chat. `seen`: the `version` of the change that the owner saw, for an approve. `asked`: Zernio was asked (so the decision may have reached the ad network), whatever came back.
   * `change`: the change as it was read right before a confirm that was sent. `changeStatus`: Zernio's status of it after a refusal.
   * `before`: the confirms that the app has as not ended, with the ad account of each: this one waits for those of its own account.
   */
  decideAdChange: (
    workspaceId: string,
    decision: {
      chatId: string;
      changeId: string;
      decision: 'approve' | 'reject';
      owner: boolean;
      seen?: string | null;
      before?: { changeId: string; jobId?: string | null; adAccountId: string; at: number }[];
    },
  ) => Promise<ZernioReply & { asked: boolean; change?: unknown; changeStatus?: string }>;
  /** How confirms of this workspace stand that had not ended. One that is not asked for now is `later`. Not in an object from before it. */
  adChangeResults: (
    workspaceId: string,
    confirms: { chatId: string; changeId: string; jobId?: string | null }[],
  ) => Promise<{ results: unknown[] }>;
  /** The set-up's Brain step: whether the chat's turn runs or waits on a card, and the brain files it staged. */
  brainRun: (
    workspaceId: string,
    chatId: string,
  ) => Promise<
    ChatAnswer<{
      status: 'queued' | 'running' | 'waiting' | 'idle';
      staged: StagedBrainFile[];
      /** The version of the staged set, for the decision. */
      version?: string | null;
      /** Whether `staged` has the diffs of that set; without it, only its paths. */
      diffs?: boolean;
      last?: ChatLastEvents;
    }>
  >;
  /**
   * The brain files a chat staged, for the app to publish: refused (409) while the chat's turn runs, 404 with none. `shown`: the version
   * that the person decides on; when the set has another one, the chat's card gets the set as it is now.
   */
  stagedBrain: (
    workspaceId: string,
    chatId: string,
    shown?: string | null,
  ) => Promise<
    ChatAnswer<{
      entries: Array<{ path: string; status: 'modified' | 'added' | 'deleted'; base: string | null; sha256?: string }>;
      files: Array<[string, Uint8Array]>;
      /** The version of the staged set: the decision drops only this one. */
      version: string | null;
      /** Staged paths whose file could not be read as staged: an Approve is refused (a Reject drops them). */
      missing?: string[];
    }>
  >;
  /** After the app published them (approve) or not (reject): the staged files go, and the chat says so. */
  stagedBrainDecided: (
    workspaceId: string,
    decision: {
      chatId: string;
      decision: 'approve' | 'reject';
      userEmail: string;
      id?: string | null;
      version?: string | null;
      files: string[];
    },
  ) => Promise<ChatAnswer>;
}

/** The saved copies in the storage: all, those that wait for their delete, and those older than a day that no record names. */
export type SavedHomes = Record<'all' | 'toRemove' | 'unrecorded', { copies: number; bytes: number }>;

/** One event of a chat as the object keeps it (chat/contract.ts AgentEvent). */
export type StoredChatEvent = { seq: number; sessionId: string; ts: string; type: string; payload: Record<string, unknown> };

/** Zernio's answer, passed on as it came (the app shows its error body: a 409 carries the object's current values). */
export type ZernioReply = { status: number; body: unknown };

/**
 * What a token came from: its Zernio workspace, and when a person gave that login or key (ISO time; a renewal of the login keeps it).
 * What was made with one (a staged ad change, a chosen ad account) is only used with the same workspace.
 */
export type ZernioSource = { zernioWorkspaceId: string | null; since: string };

/** One brain file a chat staged, as madison-agentd's StagedFile (the chat's staged card). */
export type StagedBrainFile = {
  path: string;
  status: 'modified' | 'added' | 'deleted';
  additions: number;
  deletions: number;
  diff: string;
};

/** The agent CLI of a cloud chat (as the model providers of providers/providers.ts name them). */
export type ChatProvider = 'claude' | 'codex' | 'gemini';

/** A call taken, or why not, with the HTTP status the app answers: 400 a bad call, 404 no such card, 409 busy, 429 limits, 503 not now. */
export type ChatAnswer<T extends object = object> =
  | ({ ok: true } & T)
  | { ok: false; status: 400 | 404 | 409 | 429 | 503; message: string };

/**
 * The headers of the socket that streams one chat's events from the object to the app (the app Worker opens it after it
 * signed the member in): the workspace, the member, the chat, and the last seq the browser has. The object first sends the
 * stored events after it, then each new one, each as one JSON text message of an event (chat/contract.ts AgentEvent). When it has
 * more stored events than one socket gets, it closes the socket with the reason `more` (WorkspaceChatMore): a new one goes on.
 * A type, so that both sides spell the same names (a value here would not load in the object's Node tests).
 */
export type WorkspaceChatHeaders = {
  workspace: 'x-madison-workspace';
  user: 'x-madison-user';
  chat: 'x-madison-chat';
  after: 'x-madison-after';
};
export type WorkspaceChatMore = 'more';
