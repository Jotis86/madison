import { describe, expect, it } from 'vitest';
import { chatState } from './chat-state';
import { attentionOf, strongestAttention } from './conversation-attention';

describe('the state of a chat in the list', () => {
  it('comes from the status and the end of the last turn, as in the open chat', () => {
    expect(chatState({ status: 'queued' })).toBe('working');
    expect(chatState({ status: 'running', lastTurn: 'error' })).toBe('working');
    expect(chatState({ status: 'waiting' })).toBe('waiting');
    expect(chatState({ status: 'idle', lastTurn: 'error' })).toBe('failed');
    expect(chatState({ status: 'idle', lastTurn: 'interrupted' })).toBe('stopped');
    expect(chatState({ status: 'idle', lastTurn: 'success' })).toBeNull();
    expect(chatState({ status: 'idle' })).toBeNull();
    expect(chatState({ status: 'closed', lastTurn: 'error' })).toBeNull();
  });
  it('shows news of a chat whose turn is over, also beside the way it ended', () => {
    const row = { lastSeq: 9, seenSeq: 4, open: false };
    expect(attentionOf({ ...row, state: 'working' })).toMatchObject({ state: 'working', unread: false });
    expect(attentionOf({ ...row, state: 'waiting' })).toMatchObject({ state: 'waiting', unread: false });
    expect(attentionOf({ ...row, state: 'failed' })).toMatchObject({ state: 'failed', unread: true });
    expect(attentionOf({ ...row, state: null })).toMatchObject({ state: null, unread: true });
    expect(attentionOf({ ...row, state: null, seenSeq: 9 })).toMatchObject({ state: null, unread: false });
    expect(attentionOf({ ...row, state: null, seenSeq: 9, marked: true })).toMatchObject({ state: null, unread: true });
    expect(attentionOf({ ...row, state: null, open: true })).toMatchObject({ state: null, unread: false });
  });
  it('marks a chat with a failed ad change, also the open one, and the closed folder of it', () => {
    const row = { state: null, lastSeq: 9, seenSeq: 9, open: true };
    expect(attentionOf(row).adTrouble).toBeNull();
    const failed = attentionOf({ ...row, adTrouble: 'failed' });
    expect(failed).toEqual({ state: null, unread: false, adTrouble: 'failed' });
    expect(strongestAttention([attentionOf({ ...row, adTrouble: 'unknown' }), failed]).adTrouble).toBe('failed');
    expect(strongestAttention([attentionOf(row)]).adTrouble).toBeNull();
  });
  it('gives a closed folder the state that needs a person first', () => {
    const chats = (['stopped', 'failed', 'working', 'waiting'] as const).map((state) => ({ state, unread: false }));
    expect(strongestAttention(chats).state).toBe('waiting');
    expect(strongestAttention(chats.slice(0, 3)).state).toBe('working');
    expect(strongestAttention(chats.slice(0, 2)).state).toBe('failed');
    expect(strongestAttention([...chats.slice(0, 1), { state: null, unread: true }])).toMatchObject({ state: null, unread: true });
  });
});
