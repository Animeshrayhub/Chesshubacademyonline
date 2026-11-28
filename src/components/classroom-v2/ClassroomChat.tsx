'use client';

import React, { useState, useRef, useEffect, useMemo } from 'react';
import { type ChatMessage, type ParticipantInfo, type UserRole } from '@/lib/classroom-v2/types';
import { CHAT_MAX_LENGTH, isChatShownToViewer } from '@/lib/classroom-v2/chat';

interface ClassroomChatProps {
  messages: ChatMessage[];
  onSendMessage: (message: string, isPrivate: boolean, recipientId?: string) => Promise<boolean>;
  /** Re-send a message that failed to deliver. */
  onRetryMessage?: (messageId: string) => Promise<boolean>;
  /** Live connection state, shown so people know whether replies will arrive instantly. */
  connectionState?: 'connecting' | 'connected' | 'reconnecting' | 'disconnected';
  currentUserId: string;
  currentUserRole: UserRole;
  participants: ParticipantInfo[];
  className?: string;
}

export default function ClassroomChat({
  messages = [],
  onSendMessage,
  onRetryMessage,
  connectionState = 'connected',
  currentUserId,
  currentUserRole,
  participants = [],
  className = '',
}: ClassroomChatProps) {
  const isStudent = currentUserRole === 'student';
  // Coaches start on "All": every message, including a student's whisper, is visible at a glance.
  const [activeTab, setActiveTab] = useState<'all' | 'public' | 'private'>(isStudent ? 'private' : 'all');
  const [inputVal, setInputVal] = useState('');
  const [selectedRecipientId, setSelectedRecipientId] = useState<string>('');
  const [isSending, setIsSending] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  const viewer = useMemo(() => ({ userId: currentUserId, role: currentUserRole }), [currentUserId, currentUserRole]);

  // Messages this viewer may see (students: coach broadcasts + their own whispers with the coach).
  const visibleMessages = useMemo(
    () => messages.filter((m) => isChatShownToViewer(m, viewer)),
    [messages, viewer]
  );

  const filteredMessages = visibleMessages.filter((m) => {
    if (isStudent || activeTab === 'all') return true;
    if (activeTab === 'public') return !m.isPrivate;
    // Private messages tab for Coach/Admin
    if (!m.isPrivate) return false;
    if (selectedRecipientId) {
      return m.senderId === selectedRecipientId || m.recipientId === selectedRecipientId;
    }
    return true;
  });

  // Coach/admin: unread dot on the tab they are NOT looking at (a student's whisper must not go unnoticed).
  const incomingByTab = useMemo(() => {
    const count = { public: 0, private: 0 };
    for (const m of visibleMessages) {
      if (m.senderId === currentUserId) continue;
      if (m.isPrivate) count.private += 1;
      else count.public += 1;
    }
    return count;
  }, [visibleMessages, currentUserId]);
  const seenRef = useRef(incomingByTab);
  useEffect(() => {
    // "All" shows both kinds, so viewing it counts as having seen both.
    seenRef.current =
      activeTab === 'all'
        ? { ...incomingByTab }
        : { ...seenRef.current, [activeTab]: incomingByTab[activeTab] };
  }, [activeTab, incomingByTab]);
  const unreadPublic = activeTab === 'private' && incomingByTab.public > seenRef.current.public;
  const unreadPrivate = activeTab === 'public' && incomingByTab.private > seenRef.current.private;

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [filteredMessages.length]);

  // A coach/admin whisper needs a named student; students always write to their coach.
  const needsRecipient = !isStudent && activeTab === 'private' && !selectedRecipientId;

  const send = async (text: string) => {
    if (!text.trim() || isSending || needsRecipient) return;
    setIsSending(true);
    try {
      // For students, all messages are strictly private whispers to the coach
      const isPrivate = isStudent ? true : activeTab === 'private';
      const recipientId = isStudent ? undefined : isPrivate ? selectedRecipientId || undefined : undefined;
      await onSendMessage(text.trim(), isPrivate, recipientId);
    } finally {
      setIsSending(false);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = inputVal.trim();
    if (!text || isSending || needsRecipient) return;
    setInputVal('');
    await send(text);
  };

  const COACH_QUICK_PILLS = [
    '🔥 Brilliant find!',
    '💡 Check candidate moves',
    '🛡️ Protect your King!',
    '⚔️ Look for checks & captures',
    '⏱️ Take your time to calculate',
    '👏 Excellent technique!',
    '👀 Careful of counterplay',
  ];

  const STUDENT_QUICK_PILLS = [
    '🙋 Could you repeat that move?',
    '🤔 What about a sacrifice?',
    '💡 I see a tactic here!',
    '👍 Understood coach!',
    '⏱️ Calculating candidate moves...',
  ];

  const quickPills = isStudent ? STUDENT_QUICK_PILLS : COACH_QUICK_PILLS;
  const isLive = connectionState === 'connected';

  return (
    <div className={`flex flex-col h-full bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden ${className}`}>
      {/* Tab Header */}
      <div className="h-9 bg-slate-950/80 px-2.5 border-b border-slate-800 flex items-center justify-between select-none">
        {isStudent ? (
          <div className="flex items-center gap-1.5 text-xs font-bold text-amber-300">
            <span>🔒</span>
            <span>Direct Line to Coach</span>
            <span className="text-[10px] text-slate-400 font-normal hidden sm:inline">(Whispers only)</span>
          </div>
        ) : (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setActiveTab('all')}
              className={`px-3 py-1 rounded-lg text-xs font-bold transition-colors ${
                activeTab === 'all'
                  ? 'bg-slate-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
              }`}
            >
              All
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('public')}
              className={`relative px-3 py-1 rounded-lg text-xs font-bold transition-colors ${
                activeTab === 'public'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
              }`}
            >
              Broadcast
              {unreadPublic && (
                <span
                  aria-label="New broadcast messages"
                  className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-400 ring-2 ring-slate-950"
                />
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('private')}
              className={`relative px-3 py-1 rounded-lg text-xs font-bold transition-colors flex items-center gap-1 ${
                activeTab === 'private'
                  ? 'bg-purple-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
              }`}
            >
              <span>🔒</span>
              <span>Whispers</span>
              {unreadPrivate && (
                <span
                  aria-label="New whispers"
                  className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-400 ring-2 ring-slate-950"
                />
              )}
            </button>
          </div>
        )}

        {!isStudent && activeTab === 'private' && (
          <select
            value={selectedRecipientId}
            onChange={(e) => setSelectedRecipientId(e.target.value)}
            aria-label="Whisper recipient"
            className="bg-slate-800 text-slate-200 text-[10px] font-bold px-2 py-1 rounded border border-slate-700 focus:outline-none"
          >
            <option value="">Choose a student…</option>
            {participants
              .filter((p) => p.role === 'student')
              .map((s) => (
                <option key={s.userId} value={s.userId}>
                  {s.firstName} {s.lastName}
                </option>
              ))}
          </select>
        )}
      </div>

      {/* Connection status: tells people whether replies arrive instantly or may be delayed */}
      {!isLive && (
        <div
          role="status"
          className="px-3 py-1 text-[10px] font-semibold bg-amber-500/10 text-amber-300 border-b border-amber-500/20"
        >
          {connectionState === 'disconnected'
            ? 'Disconnected from the live classroom. Messages may not send until you are back online.'
            : 'Reconnecting to the live classroom… messages still send, but replies may be delayed.'}
        </div>
      )}

      {/* Message Stream */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-3 space-y-2 text-xs" aria-live="polite">
        {filteredMessages.length === 0 ? (
          <div className="h-32 flex items-center justify-center text-slate-500 text-xs text-center">
            {isStudent
              ? 'No messages yet. Write to your coach below.'
              : activeTab === 'public' || activeTab === 'all'
              ? 'No messages yet. Say hello!'
              : needsRecipient
              ? 'Choose a student to see and send whispers.'
              : 'No private messages.'}
          </div>
        ) : (
          filteredMessages.map((m) => {
            const isMe = m.senderId === currentUserId;
            const isCoachSender = m.senderRole === 'coach' || m.senderRole === 'admin';
            const time = new Date(m.createdAt);

            return (
              <div key={m.id} className={`flex flex-col ${isMe ? 'items-end' : 'items-start'}`}>
                <div className="flex items-center gap-1.5 mb-0.5 text-[10px] text-slate-400">
                  <span className={`font-bold ${isCoachSender ? 'text-amber-400' : 'text-blue-400'}`}>
                    {isMe ? 'You' : m.senderName}
                  </span>
                  <span>•</span>
                  <span>
                    {Number.isNaN(time.getTime())
                      ? ''
                      : time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                  {m.isPrivate && (
                    <span className="text-purple-400 font-bold">
                      [Private
                      {!isStudent && isMe && m.recipientId
                        ? ` → ${participants.find((p) => p.userId === m.recipientId)?.firstName || 'student'}`
                        : ''}
                      ]
                    </span>
                  )}
                </div>
                <div
                  className={`px-3 py-1.5 rounded-2xl max-w-[85%] break-words leading-relaxed shadow-sm ${
                    isMe
                      ? `bg-blue-600 text-white rounded-tr-none ${m.status === 'sending' ? 'opacity-70' : ''} ${
                          m.status === 'failed' ? 'ring-1 ring-rose-400' : ''
                        }`
                      : isCoachSender
                      ? 'bg-slate-800 text-slate-100 border border-amber-500/20 rounded-tl-none'
                      : 'bg-slate-800 text-slate-200 rounded-tl-none'
                  }`}
                >
                  {m.message}
                </div>
                {isMe && m.status === 'sending' && (
                  <span className="mt-0.5 text-[10px] text-slate-500">Sending…</span>
                )}
                {isMe && m.status === 'sent' && <span className="mt-0.5 text-[10px] text-emerald-500/80">✓ Sent</span>}
                {isMe && m.status === 'failed' && (
                  <span className="mt-0.5 text-[10px] text-rose-400">
                    Not sent.{' '}
                    {onRetryMessage && (
                      <button
                        type="button"
                        onClick={() => onRetryMessage(m.id)}
                        className="underline font-semibold hover:text-rose-300"
                      >
                        Retry
                      </button>
                    )}
                  </span>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Quick-Response & Praise Pills Bar */}
      <div className="px-2 py-1.5 bg-slate-950/90 border-t border-slate-800/80 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
        <span className="text-[10px] text-slate-500 font-semibold uppercase tracking-wider shrink-0 pl-0.5">Quick:</span>
        {quickPills.map((pill) => (
          <button
            key={pill}
            type="button"
            disabled={isSending || needsRecipient}
            onClick={() => send(pill)}
            className="shrink-0 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-slate-850 hover:bg-slate-750 text-slate-300 hover:text-white border border-slate-750 hover:border-blue-500/50 transition-all active:scale-95 disabled:opacity-40"
          >
            {pill}
          </button>
        ))}
      </div>

      {/* Message Input Form */}
      <form onSubmit={handleSend} className="p-2 bg-slate-950 border-t border-slate-800 flex items-center gap-2">
        <input
          type="text"
          value={inputVal}
          maxLength={CHAT_MAX_LENGTH}
          onChange={(e) => setInputVal(e.target.value)}
          disabled={needsRecipient}
          aria-label="Chat message"
          placeholder={
            isStudent
              ? 'Message your coach…'
              : needsRecipient
              ? 'Choose a student to whisper to…'
              : activeTab === 'private'
              ? 'Send private message…'
              : 'Send a message to class…'
          }
          className="flex-1 bg-slate-900 border border-slate-750 focus:border-blue-500 rounded-xl px-3 py-1.5 text-xs text-slate-200 placeholder-slate-500 focus:outline-none disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={!inputVal.trim() || isSending || needsRecipient}
          className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white font-bold text-xs rounded-xl transition-all shadow"
        >
          Send
        </button>
      </form>
    </div>
  );
}
