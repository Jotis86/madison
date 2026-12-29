import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  cloud: true,
  send: vi.fn(),
  membersChoose: vi.fn(),
  roleOfEmail: vi.fn(),
  findChatRoutine: vi.fn(),
}));
vi.mock('@madison/core/db', () => ({ getDb: () => 'db' }));
vi.mock('../install-mode', () => ({ cloudMode: () => h.cloud }));
vi.mock('../services/require-model', () => ({ requireModel: async () => undefined }));
vi.mock('../chat/settle-ad-changes', () => ({ adChangeNews: async () => null }));
vi.mock('../chat/agent-backend', () => ({ agentBackend: () => ({ sendMessage: h.send }) }));
vi.mock('../chat/write-title', () => ({ writeChatTitle: vi.fn() }));
vi.mock('../repositories/chat.repository', () => ({
  findChatSession: async () => ({ id: 'chat', title: 'Spend', createdAt: new Date(0), updatedAt: new Date(0) }),
  updateChatSession: vi.fn(),
}));
vi.mock('../repositories/chat-routines.repository', () => ({
  findChatRoutine: h.findChatRoutine,
  claimChatRoutine: vi.fn(),
  updateChatRoutine: vi.fn(),
}));
vi.mock('../repositories/member-model.repository', () => ({ readMembersChooseModel: h.membersChoose }));
vi.mock('../members/members', () => ({ roleOf: vi.fn(), roleOfEmail: h.roleOfEmail }));

import { runChatRoutine } from '../chat/run-routine';
import { sendChatMessage } from '../chat/send-message';

const by = { workspaceId: 'ws', userEmail: 'mia@example.com' };
const WAYS = {
  'a message': () => sendChatMessage({ ...by, sessionId: 'chat', messageId: 'm1', text: 'And now?', images: [] }),
  'a follow-up that is run by hand': () => runChatRoutine({ ...by, routineId: 'r1' }),
};

beforeEach(() => {
  vi.clearAllMocks();
  h.cloud = true;
  h.send.mockResolvedValue({ seq: 1 });
  h.membersChoose.mockResolvedValue(false);
  h.findChatRoutine.mockResolvedValue({
    id: 'r1',
    name: 'Later',
    prompt: 'Did CPA recover?',
    kind: 'followup',
    scope: null,
    schedule: { at: '2026-10-14T08:00:00.000Z', timeZone: 'UTC' },
    threadSessionId: 'chat',
    nextRunAt: null,
  });
});

describe.each(Object.entries(WAYS))('%s, while the members cannot choose the model', (_name, start) => {
  it('is held to the model of the workspace for a member, an admin and a person who left', async () => {
    for (const role of ['member', 'admin', null]) {
      h.roleOfEmail.mockResolvedValue(role);
      await start();
      expect(h.send).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: 'chat', onWorkspaceModel: true }));
    }
    expect(h.roleOfEmail).toHaveBeenCalledWith('db', 'ws', 'mia@example.com');
  });

  it('is not held for an owner, while the members can choose, and in a self-hosted Madison', async () => {
    h.roleOfEmail.mockResolvedValue('owner');
    await start();
    h.roleOfEmail.mockResolvedValue('member');
    h.membersChoose.mockResolvedValue(true);
    await start();
    h.membersChoose.mockResolvedValue(false);
    h.cloud = false;
    await start();
    expect(h.send).toHaveBeenCalledTimes(3);
    for (const [message] of h.send.mock.calls) expect(message).not.toHaveProperty('onWorkspaceModel');
  });
});
