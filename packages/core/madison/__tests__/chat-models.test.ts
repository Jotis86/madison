import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  cloud: true,
  choice: { provider: 'claude', model: null, endpointUrl: null } as { provider: string; model: string | null; endpointUrl: string | null },
  keys: { anthropic: 'none', openai: 'none', gemini: 'none' } as Record<string, string>,
  readRuntimes: vi.fn(),
  setModel: vi.fn(),
  readAgentProvider: vi.fn(),
  readAgentLogin: vi.fn(),
  readLast: vi.fn(),
  saveLast: vi.fn(),
  findChatSession: vi.fn(),
  updateChatSession: vi.fn(),
  membersChoose: vi.fn(),
  roleOf: vi.fn(),
}));
vi.mock('@madison/core/db', () => ({ getDb: () => 'db' }));
vi.mock('../install-mode', () => ({ cloudMode: () => h.cloud }));
vi.mock('../agent-login', () => ({ readAgentLogin: h.readAgentLogin }));
vi.mock('../chat/agent-backend', () => ({ agentBackend: () => ({ readRuntimes: h.readRuntimes, setModel: h.setModel }) }));
vi.mock('../repositories/chat.repository', () => ({ findChatSession: h.findChatSession, updateChatSession: h.updateChatSession }));
vi.mock('../repositories/chat-model.repository', () => ({ readLastChatModel: h.readLast, saveLastChatModel: h.saveLast }));
vi.mock('../repositories/member-model.repository', () => ({ readMembersChooseModel: h.membersChoose }));
vi.mock('../members/members', () => ({ roleOf: h.roleOf, roleOfEmail: vi.fn() }));
vi.mock('../secrets/anthropic-key', () => ({ readAnthropicKeyStatus: async () => ({ source: h.keys.anthropic }) }));
vi.mock('../secrets/provider-key', () => ({
  readModelChoice: async () => ({ choice: h.choice }),
  readProviderKeyStatus: async (_db: unknown, name: string) => ({ source: h.keys[name] }),
}));
vi.mock('../services/agent-client', () => ({ readAgentProvider: h.readAgentProvider, requireAgentEndpoint: () => 'the agent' }));

import { chooseNewChatModel, readChatModels, requireNewChatModel, setChatModel } from '../chat/chat-models';
import { chatModelChoiceSchema } from '../chat/contract';
import { chatModelGroups, modelName, offersModel } from '../providers/chat-models';
import { OPENROUTER_MODELS } from '../providers/openrouter';
import { MODEL_PROVIDERS, SUGGESTED_MODELS } from '../providers/providers';

const PERSON = { workspaceId: 'ws', userId: 'u1' };
const CLAUDE = SUGGESTED_MODELS.claude;
const GEMINI = SUGGESTED_MODELS.gemini;
/** The agent service of a self-hosted Madison that runs on Claude, with Codex and Gemini to start. */
const agent = (provider: object = {}, more: object = {}) => ({
  provider: {
    chosen: 'claude',
    chosenFrom: null,
    running: 'claude',
    available: ['claude', 'codex', 'gemini'],
    model: null,
    modelsInSettings: { claude: null, codex: null, gemini: null },
    keysInSettings: { openai: false, gemini: false, endpoint: false },
    ...provider,
  },
  defaultModels: {},
  codexLogin: 'none',
  codexEndpoint: null,
  ...more,
});

beforeEach(() => {
  vi.resetAllMocks();
  h.cloud = true;
  h.choice = { provider: 'claude', model: null, endpointUrl: null };
  h.keys = { anthropic: 'none', openai: 'none', gemini: 'none' };
  h.membersChoose.mockResolvedValue(true);
  h.roleOf.mockResolvedValue('member');
  h.readLast.mockResolvedValue(null);
  h.saveLast.mockResolvedValue(undefined);
  h.findChatSession.mockResolvedValue({ id: 'chat' });
  h.readRuntimes.mockResolvedValue({ runtime: null, newChats: 'claude', chosen: null });
  h.readAgentLogin.mockResolvedValue({ claude: { state: 'ok' }, model: { runtime: 'claude', needed: false } });
});

describe('the list of the menu', () => {
  const facts = {
    connected: ['gemini', 'claude'] as const,
    defaults: {},
    connectable: [],
    workspace: { provider: 'claude' as const, model: null },
    fixed: {},
    ownEndpoint: false,
  };

  it('has the short list of Settings for each connected provider, and the model that is set now', () => {
    expect(chatModelGroups(facts)).toEqual([
      { provider: 'claude', models: [null, ...CLAUDE] },
      { provider: 'gemini', models: [...GEMINI] },
    ]);
    const other = { ...facts, workspace: { provider: 'claude' as const, model: 'claude-old-1' } };
    expect(chatModelGroups(other, { provider: 'gemini', model: 'gemini-own' })).toEqual([
      { provider: 'claude', models: ['claude-old-1', ...CLAUDE] },
      { provider: 'gemini', models: ['gemini-own', ...GEMINI] },
    ]);
    expect(chatModelGroups({ ...facts, workspace: { provider: 'claude', model: CLAUDE[1] } })[0].models).toEqual([...CLAUDE]);
  });

  it('has only the model that the settings fix, and only the one that is set on a custom endpoint', () => {
    expect(chatModelGroups({ ...facts, fixed: { claude: 'claude-fixed' } })[0].models).toEqual(['claude-fixed']);
    const codex = { connected: ['codex'] as const, connectable: [], workspace: { provider: 'codex' as const, model: 'llama' }, fixed: {} };
    expect(chatModelGroups({ ...codex, ownEndpoint: true })).toEqual([{ provider: 'codex', models: ['llama'] }]);
  });

  it('offers a model only with its own provider', () => {
    const groups = chatModelGroups(facts);
    expect(offersModel(groups, { provider: 'claude', model: CLAUDE[0] })).toBe(true);
    expect(offersModel(groups, { provider: 'gemini', model: CLAUDE[0] })).toBe(false);
    expect(offersModel(groups, { provider: 'gemini', model: null })).toBe(false);
    expect(offersModel(groups, { provider: 'codex', model: SUGGESTED_MODELS.codex[0] })).toBe(false);
  });

  it('names each model of the list as a person reads it', () => {
    expect(MODEL_PROVIDERS.flatMap((provider) => SUGGESTED_MODELS[provider].map(modelName))).toEqual([
      'Opus 5.5',
      'Sonnet 5.5',
      'Haiku 5.5',
      'GPT-5.2',
      'GPT-5.2 Codex',
      'Gemini 3.8 Flash',
      'Gemini 3.1 Pro Preview',
      'Gemini 3.5 Flash-Lite',
      ...OPENROUTER_MODELS.map(({ name }) => name),
    ]);
    expect(modelName('claude-opus-5-5-20261001')).toBe('Opus 5.5');
    expect(modelName('claude-sonnet-5-5[1m]')).toBe('Sonnet 5.5');
    expect(modelName('claude-opus-5')).toBe('Opus 5');
    expect(modelName('org/own:model')).toBe('org/own:model');
  });
});

describe('a hosted workspace', () => {
  it('has the providers whose key opens, and nothing to start with when there is none', async () => {
    expect(await readChatModels(PERSON)).toEqual({
      groups: [],
      current: null,
      chosen: false,
      defaults: {},
      connectable: ['claude', 'codex', 'gemini'],
    });
    h.keys = { anthropic: 'unreadable', openai: 'none', gemini: 'stored' };
    const menu = await readChatModels(PERSON);
    expect(menu.groups.map(({ provider }) => provider)).toEqual(['gemini']);
    expect(menu.current, 'the workspace runs on Claude, which has no key').toBeNull();
  });

  it('starts a new chat with the last model of the person while it is offered, else with that of the workspace', async () => {
    h.keys = { anthropic: 'stored', openai: 'none', gemini: 'stored' };
    h.choice = { provider: 'claude', model: CLAUDE[1], endpointUrl: null };
    expect(await readChatModels(PERSON)).toMatchObject({ current: { provider: 'claude', model: CLAUDE[1] }, chosen: false });
    h.readLast.mockResolvedValue({ provider: 'gemini', model: GEMINI[0] });
    expect(await readChatModels(PERSON)).toMatchObject({ current: { provider: 'gemini', model: GEMINI[0] }, chosen: true });
    for (const gone of [
      { provider: 'codex', model: SUGGESTED_MODELS.codex[0] },
      { provider: 'gemini', model: 'gemini-gone' },
    ]) {
      h.readLast.mockResolvedValue(gone);
      expect(await readChatModels(PERSON)).toMatchObject({ current: { provider: 'claude' }, chosen: false });
    }
  });

  it('says what a chat runs on: its own choice, else the model of the workspace while it is on that provider', async () => {
    h.keys = { anthropic: 'stored', openai: 'none', gemini: 'stored' };
    h.choice = { provider: 'claude', model: CLAUDE[1], endpointUrl: null };
    h.readLast.mockResolvedValue({ provider: 'gemini', model: GEMINI[0] });
    const inChat = () => readChatModels({ ...PERSON, sessionId: 'chat' });
    h.readRuntimes.mockResolvedValue({ runtime: 'claude', newChats: 'claude', chosen: null });
    expect(await inChat()).toMatchObject({ current: { provider: 'claude', model: CLAUDE[1] }, chosen: false });
    h.readRuntimes.mockResolvedValue({ runtime: 'gemini', newChats: 'claude', chosen: null });
    const older = await inChat();
    expect(older).toMatchObject({ current: { provider: 'gemini', model: null }, chosen: false });
    expect(older.groups[1].models[0], 'the default is in the list while the chat is on it').toBeNull();
    h.readRuntimes.mockResolvedValue({ runtime: 'claude', newChats: 'claude', chosen: { provider: 'claude', model: CLAUDE[2] } });
    expect(await inChat()).toMatchObject({ current: { provider: 'claude', model: CLAUDE[2] }, chosen: true });
  });
});

describe('a self-hosted Madison', () => {
  beforeEach(() => {
    h.cloud = false;
    h.readAgentProvider.mockResolvedValue(agent());
  });
  const providers = async () => (await readChatModels(PERSON)).groups.map(({ provider }) => provider);

  it('has the provider that runs, and the others whose key or login is there', async () => {
    expect(await providers()).toEqual(['claude']);
    expect((await readChatModels(PERSON)).connectable).toEqual(['codex', 'gemini']);
    h.keys.gemini = 'stored';
    h.readAgentProvider.mockResolvedValue(agent({}, { codexLogin: 'chatgpt' }));
    expect(await providers()).toEqual(['claude', 'codex', 'gemini']);
    h.keys.openai = 'stored';
    h.readAgentProvider.mockResolvedValue(agent({}, { codexLogin: 'missing' }));
    expect(await providers(), 'no Codex program').toEqual(['claude', 'gemini']);
    h.readAgentProvider.mockResolvedValue(agent({ available: ['claude'] }));
    expect(await providers(), 'the MCP proxy is off').toEqual(['claude']);
    expect((await readChatModels(PERSON)).connectable).toEqual([]);
    h.readAgentLogin.mockResolvedValue({ claude: { state: 'needed' }, model: { runtime: 'claude', needed: true } });
    expect(await readChatModels(PERSON)).toMatchObject({ groups: [], current: null });
  });

  it('has nothing that the settings make impossible', async () => {
    h.keys.gemini = 'stored';
    h.readAgentProvider.mockResolvedValue(
      agent({
        chosen: 'gemini',
        chosenFrom: 'settings',
        running: 'gemini',
        model: 'gemini-fixed',
        modelsInSettings: { claude: null, codex: null, gemini: 'gemini-fixed' },
      }),
    );
    h.readLast.mockResolvedValue({ provider: 'gemini', model: GEMINI[0] });
    expect(await readChatModels(PERSON)).toEqual({
      groups: [{ provider: 'gemini', models: ['gemini-fixed'] }],
      current: { provider: 'gemini', model: 'gemini-fixed' },
      chosen: true,
      // MADISON_PROVIDER takes one provider only.
      defaults: {},
      connectable: [],
    });
  });

  it('takes a model that the settings fix, whatever its id, and stores that the chat follows them', async () => {
    const fixedId = 'claude-opus-5-5[1m]';
    h.keys.gemini = 'stored';
    h.readAgentProvider.mockResolvedValue(agent({ model: fixedId, modelsInSettings: { claude: fixedId, codex: null, gemini: null } }));
    h.readLast.mockResolvedValue({ provider: 'claude', model: CLAUDE[1] });
    const { current, chosen } = await readChatModels(PERSON);
    expect({ current, chosen }).toEqual({ current: { provider: 'claude', model: fixedId }, chosen: true });
    const sent = chatModelChoiceSchema.parse(current);
    expect(await requireNewChatModel(PERSON, sent)).toEqual({ provider: 'claude', model: null });
    await chooseNewChatModel(PERSON, sent);
    expect(h.saveLast).toHaveBeenLastCalledWith('db', PERSON, { provider: 'claude', model: null });
    await setChatModel({ ...PERSON, sessionId: 'chat', choice: sent });
    expect(h.setModel).toHaveBeenLastCalledWith({ sessionId: 'chat', provider: 'claude', model: null });
  });

  it('offers no choice when the agent service is from before a chat had a model of its own', async () => {
    h.keys.gemini = 'stored';
    h.readAgentProvider.mockResolvedValue(agent({ model: CLAUDE[1], modelsInSettings: undefined }));
    h.readLast.mockResolvedValue({ provider: 'gemini', model: GEMINI[0] });
    const now = { provider: 'claude' as const, model: CLAUDE[1] };
    expect(await readChatModels(PERSON)).toEqual({
      groups: [{ provider: 'claude', models: [CLAUDE[1]] }],
      current: now,
      chosen: false,
      defaults: {},
      connectable: [],
    });
    await expect(requireNewChatModel(PERSON, now)).rejects.toMatchObject({ status: 400 });
  });

  it('names the default of a provider when the agent service knows it', async () => {
    const defaultModels = { claude: 'claude-opus-5-5', gemini: 'gemini-3.8-flash' };
    h.readAgentProvider.mockResolvedValue(agent({}, { defaultModels }));
    expect((await readChatModels(PERSON)).defaults).toEqual(defaultModels);
  });

  it('has no heading for OpenAI on a custom endpoint with no model set', async () => {
    h.readAgentProvider.mockResolvedValue(agent({ keysInSettings: { openai: true, gemini: false, endpoint: true } }));
    expect(await providers()).toEqual(['claude']);
  });

  it('does not give the model of a chosen provider that does not run to the one that runs', async () => {
    h.readAgentProvider.mockResolvedValue(agent({ chosen: 'gemini', chosenFrom: 'app', model: GEMINI[1] }));
    expect((await readChatModels(PERSON)).current).toEqual({ provider: 'claude', model: null });
  });

  it('goes on with the choice of the page when the agent gives no answer', async () => {
    h.readAgentProvider.mockRejectedValue(new Error('down'));
    h.choice = { provider: 'claude', model: CLAUDE[0], endpointUrl: null };
    expect(await readChatModels(PERSON)).toMatchObject({ groups: [{ provider: 'claude' }], current: { model: CLAUDE[0] } });
  });
});

describe('a choice', () => {
  beforeEach(() => {
    h.keys = { anthropic: 'stored', openai: 'none', gemini: 'none' };
  });

  it('is refused when the menu does not offer it, and nothing is stored', async () => {
    for (const choice of [
      { provider: 'claude' as const, model: 'claude-made-up' },
      { provider: 'gemini' as const, model: GEMINI[0] },
      { provider: 'claude' as const, model: GEMINI[0] },
    ]) {
      await expect(requireNewChatModel(PERSON, choice)).rejects.toMatchObject({ status: 400 });
      await expect(chooseNewChatModel(PERSON, choice)).rejects.toMatchObject({ status: 400 });
      await expect(setChatModel({ ...PERSON, sessionId: 'chat', choice })).rejects.toMatchObject({ status: 400 });
    }
    expect(h.saveLast).not.toHaveBeenCalled();
    expect(h.setModel).not.toHaveBeenCalled();
  });

  it('changes this chat and the next new chats of the person, and not the workspace', async () => {
    const choice = { provider: 'claude' as const, model: CLAUDE[2] };
    expect(await setChatModel({ ...PERSON, sessionId: 'chat', choice })).toBe(true);
    expect(h.setModel).toHaveBeenCalledWith({ sessionId: 'chat', ...choice });
    expect(h.updateChatSession).toHaveBeenCalledWith('db', { workspaceId: 'ws', sessionId: 'chat', state: { model: CLAUDE[2] } });
    expect(h.saveLast).toHaveBeenCalledWith('db', PERSON, choice);
  });

  it('stays in the chat when the last choice is not saved, and is not the last choice when the chat refuses it', async () => {
    const choice = { provider: 'claude' as const, model: CLAUDE[2] };
    h.saveLast.mockRejectedValueOnce(new Error('database'));
    expect(await setChatModel({ ...PERSON, sessionId: 'chat', choice })).toBe(true);
    h.saveLast.mockClear();
    h.setModel.mockRejectedValueOnce(new Error('409'));
    await expect(setChatModel({ ...PERSON, sessionId: 'chat', choice })).rejects.toThrow('409');
    expect(h.saveLast).not.toHaveBeenCalled();
  });

  it('asks no agent about a chat of another workspace', async () => {
    h.findChatSession.mockResolvedValue(null);
    expect(await setChatModel({ ...PERSON, sessionId: 'other', choice: { provider: 'claude', model: CLAUDE[0] } })).toBeNull();
    expect(h.readRuntimes).not.toHaveBeenCalled();
  });
});

describe('the owner turned off the choice of the members', () => {
  const OTHER = { provider: 'claude' as const, model: CLAUDE[2] };
  const WORKSPACE = { provider: 'claude' as const, model: CLAUDE[0] };
  beforeEach(() => {
    h.keys = { anthropic: 'stored', openai: 'none', gemini: 'stored' };
    h.choice = { ...WORKSPACE, endpointUrl: null };
    h.membersChoose.mockResolvedValue(false);
    h.readLast.mockResolvedValue(OTHER);
  });
  const chosen = (choice: object, provider = 'claude') =>
    h.readRuntimes.mockResolvedValue({ runtime: provider, newChats: 'claude', chosen: choice });

  it('a member has the model of the workspace alone, in a new chat and in one with a model of its own', async () => {
    const only = {
      groups: [{ provider: 'claude', models: [CLAUDE[0]] }],
      current: WORKSPACE,
      chosen: false,
      connectable: [],
      locked: true,
    };
    expect(await readChatModels(PERSON)).toMatchObject(only);
    chosen(OTHER);
    expect(await readChatModels({ ...PERSON, sessionId: 'chat' })).toMatchObject(only);
    // A chat keeps its provider: there it is the default of that one.
    chosen({ provider: 'gemini', model: GEMINI[0] }, 'gemini');
    expect((await readChatModels({ ...PERSON, sessionId: 'chat' })).current).toEqual({ provider: 'gemini', model: null });
  });

  it('refuses another model from a member, also one that the workspace has, and stores nothing', async () => {
    for (const choice of [OTHER, { provider: 'gemini' as const, model: GEMINI[0] }]) {
      await expect(requireNewChatModel(PERSON, choice)).rejects.toMatchObject({ status: 403 });
      await expect(chooseNewChatModel(PERSON, choice)).rejects.toMatchObject({ status: 403 });
      await expect(setChatModel({ ...PERSON, sessionId: 'chat', choice })).rejects.toMatchObject({ status: 403 });
    }
    expect(h.saveLast).not.toHaveBeenCalled();
    expect(h.setModel).not.toHaveBeenCalled();
  });

  it('a new chat of a member does not start with the last choice, also one of another provider', async () => {
    h.readLast.mockResolvedValue({ provider: 'gemini', model: GEMINI[0] });
    expect(await readChatModels(PERSON)).toMatchObject({ current: WORKSPACE, chosen: false, locked: true });
    h.roleOf.mockResolvedValue('owner');
    expect(await readChatModels(PERSON)).toMatchObject({ current: { provider: 'gemini' }, chosen: true });
  });

  it('changes nothing for an owner, for members who can choose, and in a self-hosted Madison', async () => {
    const free = async () => {
      expect(await requireNewChatModel(PERSON, OTHER)).toEqual(OTHER);
      expect((await readChatModels(PERSON)).locked).toBeUndefined();
    };
    h.roleOf.mockResolvedValue('owner');
    await free();
    h.roleOf.mockResolvedValue('member');
    h.membersChoose.mockResolvedValue(true);
    await free();
    h.cloud = false;
    h.membersChoose.mockResolvedValue(false);
    h.readAgentProvider.mockResolvedValue(agent());
    await free();
  });
});
