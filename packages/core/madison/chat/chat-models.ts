import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { getDb } from '@madison/core/db';
import { logger } from '@madison/core/logger';
import { readAgentLogin } from '../agent-login';
import { cloudMode } from '../install-mode';
import {
  type ChatModelChoice,
  type ChatModelFacts,
  type ChatModelMenu,
  chatModelGroups,
  offersModel,
  withFixedModel,
} from '../providers/chat-models';
import { isHeldToWorkspaceModel } from '../members/workspace-model';
import { MODEL_PROVIDERS, type ModelProvider } from '../providers/providers';
import { findChatSession, updateChatSession } from '../repositories/chat.repository';
import { readLastChatModel, saveLastChatModel } from '../repositories/chat-model.repository';
import { readAnthropicKeyStatus } from '../secrets/anthropic-key';
import { readModelChoice, readProviderKeyStatus } from '../secrets/provider-key';
import { readAgentProvider, requireAgentEndpoint } from '../services/agent-client';
import { CLOUD_PROVIDERS, type CloudProvider, isCloudModelId } from '../setup/cloud-keys-contract';
import { agentBackend } from './agent-backend';

/** A hosted workspace: the providers whose key opens, and the model that the owner chose. No key leaves this function. */
async function hostedFacts(): Promise<ChatModelFacts> {
  const [{ choice }, claude, codex, gemini] = await Promise.all([
    readModelChoice(getDb),
    readAnthropicKeyStatus(getDb),
    readProviderKeyStatus(getDb, 'openai'),
    readProviderKeyStatus(getDb, 'gemini'),
  ]);
  const keys = { claude, codex, gemini };
  const hasKey = (provider: CloudProvider) => keys[provider].source === 'stored';
  return {
    connected: CLOUD_PROVIDERS.filter(hasKey),
    connectable: CLOUD_PROVIDERS.filter((provider) => !hasKey(provider)),
    workspace: { provider: choice.provider, model: choice.model && isCloudModelId(choice.model) ? choice.model : null },
    fixed: {},
    ownEndpoint: false,
  };
}

/** A self-hosted Madison: what the agent service says that it can run, with the keys that the page stored. */
async function ownFacts(): Promise<ChatModelFacts> {
  const [{ choice }, openai, gemini, openrouter, said, login] = await Promise.all([
    readModelChoice(getDb),
    readProviderKeyStatus(getDb, 'openai'),
    readProviderKeyStatus(getDb, 'gemini'),
    readProviderKeyStatus(getDb, 'openrouter'),
    readAgentProvider().catch(() => null),
    Promise.resolve()
      .then(() => readAgentLogin(requireAgentEndpoint()))
      .catch(() => null),
  ]);
  const agent = said?.provider;
  // No answer: only the choice of the page is known, and the agent says at the next message what is wrong.
  if (!said || !agent)
    return {
      connected: [choice.provider],
      connectable: [],
      workspace: { provider: choice.provider, model: choice.model },
      fixed: {},
      ownEndpoint: false,
    };
  const running = agent.running;
  const followsOnly = agent.modelsInSettings === undefined;
  const signedIn: Record<ModelProvider, boolean> = {
    claude: login?.claude?.state === 'ok',
    codex:
      said.codexLogin !== 'missing' &&
      (agent.keysInSettings.openai || openai.source === 'stored' || said.codexLogin === 'chatgpt' || said.codexLogin === 'api_key'),
    gemini: agent.keysInSettings.gemini || gemini.source === 'stored',
    openrouter: agent.keysInSettings.openrouter || openrouter.source === 'stored',
  };
  const canRun = (provider: ModelProvider) =>
    agent.chosenFrom === 'settings' ? agent.chosen === provider : agent.available.includes(provider);
  const connected = MODEL_PROVIDERS.filter((provider) =>
    // The one that runs is there unless its login is clearly missing; another one only when its login is clearly there.
    provider === running ? login?.model.needed !== true : canRun(provider) && signedIn[provider],
  );
  return {
    connected,
    connectable: followsOnly ? [] : MODEL_PROVIDERS.filter((provider) => canRun(provider) && !connected.includes(provider)),
    // The model of a chosen provider that does not run is not the one of the provider that runs in its place.
    workspace: { provider: running, model: agent.chosen === running ? agent.model : null },
    fixed: agent.modelsInSettings ?? {},
    defaults: said.defaultModels,
    followsOnly,
    // An address of the page is not used when the settings have OpenAI's own key.
    ownEndpoint:
      said.codexEndpoint === true || agent.keysInSettings.endpoint || (choice.endpointUrl !== null && !agent.keysInSettings.openai),
  };
}

const readFacts = () => (cloudMode() ? hostedFacts() : ownFacts());

type Person = { workspaceId: string; userId: string };

/** What a new chat of this person starts with: the model they chose last while it is still offered, else the workspace's (always when `locked`). */
async function forNewChat(
  facts: ChatModelFacts,
  person: Person,
  locked: boolean,
): Promise<{ current: ChatModelChoice | null; chosen: boolean }> {
  const last = facts.followsOnly || locked ? null : await readLastChatModel(getDb(), person);
  const fixed = last && withFixedModel(last, facts);
  if (fixed && offersModel(chatModelGroups(facts), fixed)) return { current: fixed, chosen: true };
  const { workspace } = facts;
  return { current: facts.connected.includes(workspace.provider) ? withFixedModel(workspace, facts) : null, chosen: false };
}

/** What this chat runs on from its next message: its own choice, else the workspace's model while the chat is on that provider. */
async function ofChat(facts: ChatModelFacts, sessionId: string): Promise<{ current: ChatModelChoice; chosen: boolean }> {
  const { runtime, newChats, chosen } = await agentBackend().readRuntimes({ sessionId });
  if (chosen) return { current: withFixedModel(chosen, facts), chosen: true };
  return { current: ofWorkspace(facts, runtime ?? newChats), chosen: false };
}

/** The workspace's model for a chat on `provider`. A chat keeps its provider: on another one than the workspace's, it is that one's default. */
function ofWorkspace(facts: ChatModelFacts, on: ModelProvider | null): ChatModelChoice {
  const { workspace } = facts;
  const provider = on ?? workspace.provider;
  return withFixedModel({ provider, model: provider === workspace.provider ? workspace.model : null }, facts);
}

/** The menu of the chat box. `sessionId`: of this chat; without it, of a new one. Whether the person may connect a provider is the route's to say. */
export const readChatModels = async (where: Person & { sessionId?: string }): Promise<ChatModelMenu> => menuOf(await readFacts(), where);

async function menuOf(facts: ChatModelFacts, { sessionId, ...person }: Person & { sessionId?: string }): Promise<ChatModelMenu> {
  const locked = cloudMode() && (await isHeldToWorkspaceModel(getDb(), person.workspaceId, { userId: person.userId }));
  const now = await (sessionId ? ofChat(facts, sessionId) : forNewChat(facts, person, locked));
  if (locked) {
    // Of a chat with a model of its own, too: the next message of this person puts it back (sendChatMessage).
    const current = now.chosen && now.current ? ofWorkspace(facts, now.current.provider) : now.current;
    const groups = current ? [{ provider: current.provider, models: [current.model] }] : [];
    return { groups, current, chosen: false, defaults: facts.defaults ?? {}, connectable: [], locked };
  }
  return { groups: chatModelGroups(facts, now.current), ...now, defaults: facts.defaults ?? {}, connectable: [...facts.connectable] };
}

/**
 * A name from the browser is never trusted: only what the menu of this chat (or of a new one) offers now. Answers with what to store: a model
 * that the settings fix is theirs to say, so the chat has none of its own, and follows them when they change.
 */
async function requireOffered(choice: ChatModelChoice, where: Person & { sessionId?: string }): Promise<ChatModelChoice> {
  const facts = await readFacts();
  const { groups, locked } = await menuOf(facts, where);
  if (!facts.followsOnly && offersModel(groups, choice)) return facts.fixed[choice.provider] ? { ...choice, model: null } : choice;
  if (locked)
    throw new ApiError({
      code: ErrorCodes.INSUFFICIENT_PERMISSIONS,
      status: 403,
      message: 'Members use the model of this workspace.',
    });
  throw new ApiError({
    code: ErrorCodes.INVALID_FIELD_VALUE,
    status: 400,
    message: 'Madison cannot use this model now. Choose another one.',
    param: 'model',
  });
}

/** The choice for a new chat, checked. */
export const requireNewChatModel = (person: Person, choice: ChatModelChoice): Promise<ChatModelChoice> => requireOffered(choice, person);

/** The model that the next new chats of this person start with. Nothing else changes. */
export async function chooseNewChatModel(person: Person, choice: ChatModelChoice): Promise<void> {
  await saveLastChatModel(getDb(), person, await requireOffered(choice, person));
}

/**
 * The model of one chat from its next message on, and of this person's next new chats. The workspace's model stays. Null when the workspace
 * has no such chat. A chat that has messages of another provider refuses it (409): its history goes to no other company.
 */
export async function setChatModel({
  sessionId,
  choice,
  ...person
}: Person & { sessionId: string; choice: ChatModelChoice }): Promise<true | null> {
  const db = getDb();
  const { workspaceId } = person;
  if (!(await findChatSession(db, { workspaceId, sessionId }))) return null;
  const checked = await requireOffered(choice, { ...person, sessionId });
  await agentBackend().setModel({ sessionId, ...checked });
  await updateChatSession(db, { workspaceId, sessionId, state: { model: checked.model } });
  // The chat has its model already: a failure here only leaves the next new chat on the one before.
  await saveLastChatModel(db, person, checked).catch((error: unknown) =>
    logger.warn('[madison/chat] the last chosen model was not saved', { error: error instanceof Error ? error.name : 'unknown' }),
  );
  return true;
}
