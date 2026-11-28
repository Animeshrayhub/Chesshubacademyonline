/**
 * Chat: one id per message on every delivery path, private messages only to the two people
 * involved, honest failure reporting, and a history that renders correctly.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { db, fakeUuid } from './_fakeDb';

const membership = vi.fn(async (..._a: any[]) => true);
vi.mock('@/lib/supabase/admin', async () => {
  const { db } = await import('./_fakeDb');
  return { createSupabaseAdmin: () => db };
});
vi.mock('@/lib/classroom-v2/audit', () => ({ logClassroomAudit: async () => {} }));
vi.mock('@/lib/classroom-v2/timeline', () => ({ logClassroomTimelineEvent: async () => {} }));
vi.mock('@/lib/classes/membership', () => ({ isUserClassMember: (...a: any[]) => membership(...a) }));

import { mutateClassroomSendChat } from '@/lib/classroom-v2/server';
import {
  parseChatRow,
  mergeChatMessages,
  isChatVisibleTo,
  isChatShownToViewer,
  encodeChatText,
  isValidChatMessageId,
  newChatMessageId,
  CHAT_MAX_LENGTH,
} from '@/lib/classroom-v2/chat';
import type { ChatMessage } from '@/lib/classroom-v2/types';

const CLASS = 'class-1';
const SESSION = 'sess-chat-1';
const COACH_USER = 'coach-user-1';
const STUDENT_1 = 'student-user-1';
const STUDENT_2 = 'student-user-2';

let sent: Array<{ topic: string; event: string; payload: any }> = [];

beforeEach(() => {
  db.reset();
  sent = [];
  membership.mockReset();
  membership.mockImplementation(async (userId: string) => userId === STUDENT_1 || userId === STUDENT_2);
  db.seed('classes', [{ id: CLASS, coach_id: 'coach-profile-1' }]);
  db.seed('coach_profiles', [{ id: 'coach-profile-1', user_id: COACH_USER }]);
  db.seed('classroom_chat', []);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_u: string, init: any) => {
      for (const m of JSON.parse(init.body).messages) sent.push(m);
      return { ok: true, status: 200 };
    })
  );
});
afterEach(() => vi.unstubAllGlobals());

const rows = () => db.tables['classroom_chat'];

describe('coach → student (public broadcast)', () => {
  it('is saved under the id the browser generated and relayed to the class with that same id', async () => {
    const id = newChatMessageId();
    const res = await mutateClassroomSendChat(CLASS, SESSION, COACH_USER, 'Coach Anna', 'coach', 'Look at e4!', false, undefined, id);

    expect(res.success).toBe(true);
    expect(res.data!.id).toBe(id);
    expect(rows()).toHaveLength(1);
    expect(rows()[0].id).toBe(id);
    expect(sent).toHaveLength(1);
    expect(sent[0].topic).toBe(`live-session:${SESSION}`);
    expect(sent[0].payload.message.id).toBe(id);
    expect(sent[0].payload.message.senderName).toBe('Coach Anna');
  });

  it('merging every delivery path of that one message leaves exactly one copy', async () => {
    const id = newChatMessageId();
    const res = await mutateClassroomSendChat(CLASS, SESSION, COACH_USER, 'Coach Anna', 'coach', 'Hello', false, undefined, id);

    const optimistic: ChatMessage = { ...res.data!, status: 'sending' };
    const direct: ChatMessage = { ...res.data!, status: 'sent' };
    const fromServerBroadcast: ChatMessage = sent[0].payload.message;
    const fromHistory = parseChatRow(rows()[0], SESSION);

    let list: ChatMessage[] = [];
    for (const m of [optimistic, direct, fromServerBroadcast, fromHistory]) list = mergeChatMessages(list, [m]);
    expect(list).toHaveLength(1);
    expect(list[0].status).toBe('sent');
  });
});

describe('student → coach (whisper)', () => {
  it('resolves the coach as recipient on the server and never uses the shared class topic', async () => {
    const id = newChatMessageId();
    const res = await mutateClassroomSendChat(CLASS, SESSION, STUDENT_1, 'Ravi K', 'student', 'I need help', true, undefined, id);

    expect(res.success).toBe(true);
    expect(res.data!.recipientId).toBe(COACH_USER);
    expect(rows()[0].message).toBe(`[PRIVATE:${COACH_USER}] I need help`);

    const topics = sent.map((m) => m.topic).sort();
    expect(topics).toEqual([`live-session:${SESSION}:u:${COACH_USER}`, `live-session:${SESSION}:u:${STUDENT_1}`].sort());
    expect(topics).not.toContain(`live-session:${SESSION}`); // other students never see it on the wire
  });

  it('a student cannot whisper to another student', async () => {
    const res = await mutateClassroomSendChat(CLASS, SESSION, STUDENT_1, 'Ravi K', 'student', 'psst', true, STUDENT_2, newChatMessageId());
    expect(res.success).toBe(false);
    expect(rows()).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('a class with no coach cannot receive a whisper (clear error, nothing sent)', async () => {
    db.seed('classes', [{ id: CLASS, coach_id: null }]);
    const res = await mutateClassroomSendChat(CLASS, SESSION, STUDENT_1, 'Ravi K', 'student', 'hello?', true);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/no coach/i);
  });
});

describe('coach → one student (whisper)', () => {
  it('is delivered only to that student and the coach', async () => {
    const res = await mutateClassroomSendChat(CLASS, SESSION, COACH_USER, 'Coach Anna', 'coach', 'Well done', true, STUDENT_1, newChatMessageId());
    expect(res.success).toBe(true);
    expect(res.data!.recipientId).toBe(STUDENT_1);
    expect(sent.map((m) => m.topic).sort()).toEqual(
      [`live-session:${SESSION}:u:${STUDENT_1}`, `live-session:${SESSION}:u:${COACH_USER}`].sort()
    );
  });

  it('must name a student, and the student must belong to the class', async () => {
    const none = await mutateClassroomSendChat(CLASS, SESSION, COACH_USER, 'Coach Anna', 'coach', 'hi', true);
    expect(none.success).toBe(false);
    expect(none.error).toMatch(/choose a student/i);

    const stranger = await mutateClassroomSendChat(CLASS, SESSION, COACH_USER, 'Coach Anna', 'coach', 'hi', true, 'stranger-9');
    expect(stranger.success).toBe(false);
    expect(sent).toHaveLength(0);
  });
});

describe('validation and failure reporting', () => {
  it('rejects empty and oversized messages', async () => {
    expect((await mutateClassroomSendChat(CLASS, SESSION, COACH_USER, 'C', 'coach', '   ')).success).toBe(false);
    const big = await mutateClassroomSendChat(CLASS, SESSION, COACH_USER, 'C', 'coach', 'x'.repeat(CHAT_MAX_LENGTH + 1));
    expect(big.success).toBe(false);
    expect(rows()).toHaveLength(0);
  });

  it('a retry with the same id is saved once and still succeeds', async () => {
    const id = newChatMessageId();
    const first = await mutateClassroomSendChat(CLASS, SESSION, COACH_USER, 'C', 'coach', 'again', false, undefined, id);
    const second = await mutateClassroomSendChat(CLASS, SESSION, COACH_USER, 'C', 'coach', 'again', false, undefined, id);
    expect(first.success && second.success).toBe(true);
    expect(rows()).toHaveLength(1);
    expect(second.data!.id).toBe(id);
  });

  it('a database failure is reported as not saved, but the message is still delivered live', async () => {
    db.insertErrors['classroom_chat'] = { message: 'permission denied' };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await mutateClassroomSendChat(CLASS, SESSION, COACH_USER, 'C', 'coach', 'live only', false, undefined, newChatMessageId());
    expect(res.success).toBe(true);
    expect(res.persisted).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it('ignores a client-supplied id that is not a UUID (cannot choose arbitrary primary keys)', async () => {
    const res = await mutateClassroomSendChat(CLASS, SESSION, COACH_USER, 'C', 'coach', 'x', false, undefined, "1'; drop table--");
    expect(res.success).toBe(true);
    expect(isValidChatMessageId(res.data!.id)).toBe(true);
    expect(res.data!.id).not.toContain('drop');
  });
});

describe('history rows render correctly', () => {
  it('has a real timestamp (history rows used to carry `timestamp`, so the UI showed "Invalid Date")', () => {
    const m = parseChatRow({ id: fakeUuid(), sender_id: 'a', sender_name: 'A', sender_role: 'coach', message: 'hi', created_at: '2026-11-27T10:00:00.000Z' });
    expect(Date.parse(m.createdAt)).not.toBeNaN();
    expect(m.createdAt).toBe('2026-11-27T10:00:00.000Z');
  });

  it('turns the stored [PRIVATE:id] prefix back into a private message with a recipient', () => {
    const m = parseChatRow({ id: fakeUuid(), sender_id: COACH_USER, sender_name: 'C', sender_role: 'coach', message: encodeChatText('secret', true, STUDENT_1), created_at: '2026-11-27T10:00:00Z' });
    expect(m.isPrivate).toBe(true);
    expect(m.recipientId).toBe(STUDENT_1);
    expect(m.message).toBe('secret'); // no raw "[PRIVATE:…]" text in the bubble
  });

  it('honours the dedicated columns on migrated databases', () => {
    const m = parseChatRow({ id: fakeUuid(), sender_id: 'a', sender_role: 'student', message: 'x', is_private: true, recipient_id: COACH_USER, created_at: '2026-11-27T10:00:00Z' });
    expect(m.isPrivate).toBe(true);
    expect(m.recipientId).toBe(COACH_USER);
  });
});

describe('who sees what', () => {
  const pub: ChatMessage = { id: '1', sessionId: 's', senderId: STUDENT_2, senderName: 'x', senderRole: 'student', message: 'm', isPrivate: false, createdAt: '' };
  const whisperToCoach: ChatMessage = { ...pub, id: '2', senderId: STUDENT_2, recipientId: COACH_USER, isPrivate: true };
  const coachToStudent1: ChatMessage = { ...pub, id: '3', senderId: COACH_USER, senderRole: 'coach', recipientId: STUDENT_1, isPrivate: true };
  const coachPublic: ChatMessage = { ...pub, id: '4', senderId: COACH_USER, senderRole: 'coach' };
  const viewer = (userId: string, role: 'student' | 'coach') => ({ userId, role });

  it('another student never gets a private message', () => {
    expect(isChatVisibleTo(whisperToCoach, viewer(STUDENT_1, 'student'))).toBe(false);
    expect(isChatVisibleTo(coachToStudent1, viewer(STUDENT_2, 'student'))).toBe(false);
  });
  it('the sender and the recipient do', () => {
    expect(isChatVisibleTo(whisperToCoach, viewer(STUDENT_2, 'student'))).toBe(true);
    expect(isChatVisibleTo(coachToStudent1, viewer(STUDENT_1, 'student'))).toBe(true);
    expect(isChatVisibleTo(whisperToCoach, viewer(COACH_USER, 'coach'))).toBe(true);
  });
  it('a student sees coach broadcasts but not other students\' public chatter', () => {
    expect(isChatShownToViewer(coachPublic, viewer(STUDENT_1, 'student'))).toBe(true);
    expect(isChatShownToViewer(pub, viewer(STUDENT_1, 'student'))).toBe(false);
  });
});

describe('mergeChatMessages', () => {
  const base = (id: string, createdAt: string, status?: ChatMessage['status']): ChatMessage => ({
    id, sessionId: 's', senderId: 'a', senderName: 'A', senderRole: 'coach', message: id, isPrivate: false, createdAt, status,
  });

  it('keeps chronological order and does not touch the list when nothing is new', () => {
    const list = [base('a', '2026-01-01T00:00:01Z', 'sent')];
    expect(mergeChatMessages(list, [base('a', '2026-01-01T00:00:01Z', 'sent')])).toBe(list); // same reference: no re-render
    const merged = mergeChatMessages(list, [base('c', '2026-01-01T00:00:03Z'), base('b', '2026-01-01T00:00:02Z')]);
    expect(merged.map((m) => m.id)).toEqual(['a', 'b', 'c']);
  });

  it('upgrades "sending" to "sent" but never downgrades', () => {
    let list = [base('a', '2026-01-01T00:00:01Z', 'sending')];
    list = mergeChatMessages(list, [base('a', '2026-01-01T00:00:02Z', 'sent')]);
    expect(list).toHaveLength(1);
    expect(list[0].status).toBe('sent');
    expect(list[0].createdAt).toBe('2026-01-01T00:00:01Z'); // the time the user saw stays stable
    expect(mergeChatMessages(list, [base('a', '2026-01-01T00:00:01Z', 'sending')])).toBe(list);
  });
});
