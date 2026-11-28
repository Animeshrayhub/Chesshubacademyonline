/**
 * Classroom V2 chat helpers (pure — shared by the server actions and the browser).
 *
 * One message has ONE id everywhere: the browser generates a UUID, the server stores
 * the row under that same id, and every delivery path (optimistic append, direct
 * broadcast, server broadcast, history reload) carries it. Merging by id is therefore
 * enough to guarantee a message is never shown twice.
 *
 * Private messages are stored in the existing `classroom_chat.message` column with a
 * `[PRIVATE:<recipientUserId>] ` prefix, which works on every deployed schema (the
 * dedicated `is_private` / `recipient_id` columns only exist after the v2 migration).
 */

import { type ChatMessage, type UserRole } from './types';

export const CHAT_MAX_LENGTH = 1000;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRIVATE_PREFIX = /^\[PRIVATE:([^\]]+)\]\s?/;

export function isValidChatMessageId(id: unknown): id is string {
  return typeof id === 'string' && UUID_PATTERN.test(id);
}

/** A fresh message id (a UUID so it can be stored as the primary key of the chat row). */
export function newChatMessageId(): string {
  const c: any = typeof globalThis !== 'undefined' ? (globalThis as any).crypto : undefined;
  if (c?.randomUUID) return c.randomUUID();
  // Fallback for very old browsers / insecure contexts: RFC4122 v4 from Math.random.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** Text as stored in `classroom_chat.message`. */
export function encodeChatText(message: string, isPrivate: boolean, recipientId?: string): string {
  return isPrivate && recipientId ? `[PRIVATE:${recipientId}] ${message}` : message;
}

/** Converts a `classroom_chat` row into the ChatMessage shape the UI renders. */
export function parseChatRow(row: any, fallbackSessionId = ''): ChatMessage {
  const rawText = String(row?.message ?? '');
  const match = PRIVATE_PREFIX.exec(rawText);
  const recipientId: string | undefined = match ? match[1] : row?.recipient_id || undefined;
  const isPrivate = Boolean(match) || row?.is_private === true;
  const rawRole = String(row?.sender_role || 'student').toLowerCase();
  const senderRole: UserRole = rawRole === 'coach' || rawRole === 'admin' ? rawRole : 'student';

  return {
    id: String(row?.id),
    sessionId: row?.session_id || fallbackSessionId,
    senderId: row?.sender_id || '',
    senderName: row?.sender_name || 'Participant',
    senderRole,
    message: match ? rawText.slice(match[0].length) : rawText,
    isPrivate,
    recipientId,
    createdAt: row?.created_at || new Date().toISOString(),
    status: 'sent',
  };
}

/**
 * Merges incoming messages into the list by id. A copy that already exists is updated
 * in place (so an optimistic "sending" message becomes "sent" instead of duplicating),
 * and the result is kept in chronological order.
 */
export function mergeChatMessages(prev: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  if (incoming.length === 0) return prev;
  const byId = new Map<string, ChatMessage>();
  for (const m of prev) byId.set(m.id, m);

  let changed = false;
  for (const m of incoming) {
    if (!m || !m.id) continue;
    const existing = byId.get(m.id);
    if (!existing) {
      byId.set(m.id, m);
      changed = true;
    } else if (existing.status !== 'sent' && m.status === 'sent') {
      // keep the earliest timestamp we showed the user, adopt the confirmed status
      byId.set(m.id, { ...existing, ...m, createdAt: existing.createdAt });
      changed = true;
    }
  }
  if (!changed) return prev;

  return Array.from(byId.values()).sort((a, b) => {
    const ta = Date.parse(a.createdAt);
    const tb = Date.parse(b.createdAt);
    if (Number.isNaN(ta) || Number.isNaN(tb) || ta === tb) return 0;
    return ta - tb;
  });
}

/** Whether a message should be shown to this viewer (defence in depth — the server already filters). */
export function isChatVisibleTo(
  m: Pick<ChatMessage, 'isPrivate' | 'senderId' | 'recipientId'>,
  viewer: { userId: string; role: UserRole }
): boolean {
  if (!m.isPrivate) return true;
  if (viewer.role === 'coach' || viewer.role === 'admin') return true;
  return m.senderId === viewer.userId || m.recipientId === viewer.userId;
}

/**
 * What the chat panel actually lists for this viewer. A student sees the coach's public
 * messages plus private messages they sent or received; coaches/admins see everything.
 */
export function isChatShownToViewer(
  m: Pick<ChatMessage, 'isPrivate' | 'senderId' | 'recipientId' | 'senderRole'>,
  viewer: { userId: string; role: UserRole }
): boolean {
  if (!isChatVisibleTo(m, viewer)) return false;
  if (viewer.role === 'student' && !m.isPrivate) return m.senderRole === 'coach' || m.senderRole === 'admin';
  return true;
}
