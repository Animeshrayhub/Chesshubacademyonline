'use client';

import React, { useState, useEffect, useTransition } from 'react';
import Modal from '@/components/ui/Modal';
import Input from '@/components/ui/Input';
import { completeClassSessionAction } from '@/actions/classes';
import { playChessSound } from '@/utils/chessAudio';
import { attendanceLabel, describeAttendanceFailures, type AttendanceStatus } from '@/lib/classes/attendance';

interface CoachClassCompletionModalProps {
  isOpen: boolean;
  onClose: () => void;
  classId: string;
  className?: string;
  durationMinutes?: number;
  students: Array<{ id: string; name: string; email: string }>;
  onCompleted?: (actualMins: number) => void;
}

export default function CoachClassCompletionModal({
  isOpen,
  onClose,
  classId,
  className = 'Live Session',
  durationMinutes = 45,
  students,
  onCompleted,
}: CoachClassCompletionModalProps) {
  const [topicCovered, setTopicCovered] = useState('Tactics & Endgame Fundamentals');
  const [sessionNotes, setSessionNotes] = useState('');
  const [recordingUrl, setRecordingUrl] = useState('');
  const [actualDuration, setActualDuration] = useState<number>(durationMinutes || 45);
  const [assignHomework, setAssignHomework] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [dispatchSuccess, setDispatchSuccess] = useState(false);
  const [isPending, startTransition] = useTransition();

  // Calculate real elapsed session duration from start time or pre-fill with scheduled duration
  useEffect(() => {
    let isMounted = true;
    if (isOpen && typeof window !== 'undefined') {
      try {
        const savedStart = localStorage.getItem(`class_start_time_${classId}`);
        if (savedStart) {
          const startTime = parseInt(savedStart, 10);
          if (!isNaN(startTime) && startTime > 0) {
            const elapsedMins = Math.max(1, Math.round((Date.now() - startTime) / 60000));
            setActualDuration(elapsedMins);
          }
        } else {
          // Fetch live session started_at from server to compute real elapsed duration
          fetch(`/api/class-status/${classId}`)
            .then((res) => res.json())
            .then((data) => {
              if (isMounted && data?.startedAt) {
                const start = new Date(data.startedAt).getTime();
                if (!isNaN(start) && start > 0) {
                  const elapsedMins = Math.max(1, Math.round((Date.now() - start) / 60000));
                  setActualDuration(elapsedMins);
                }
              }
            })
            .catch(() => {});

          if (durationMinutes) {
            setActualDuration(durationMinutes);
          }
        }

        const savedDraft = localStorage.getItem(`completion_notes_draft_${classId}`);
        if (savedDraft) setSessionNotes(savedDraft);
      } catch {}
    }
    return () => {
      isMounted = false;
    };
  }, [isOpen, classId, durationMinutes]);

  // Auto-save draft on notes change
  const handleNotesChange = (val: string) => {
    setSessionNotes(val);
    if (typeof window !== 'undefined' && classId) {
      try { localStorage.setItem(`completion_notes_draft_${classId}`, val); } catch {}
    }
  };

  // Attendance state map: studentId -> 'PRESENT' | 'LATE' | 'ABSENT' | 'EXCUSED'
  const [attendanceMap, setAttendanceMap] = useState<Record<string, AttendanceStatus>>(() => {
    const initial: Record<string, AttendanceStatus> = {};
    students.forEach((s) => {
      initial[s.id] = 'PRESENT';
    });
    return initial;
  });

  const handleStatusChange = (studentId: string, status: AttendanceStatus) => {
    setAttendanceMap((prev) => ({
      ...prev,
      [studentId]: status,
    }));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    if (!sessionNotes.trim()) {
      setErrorMsg('Please enter brief coach lesson observations or summary notes.');
      return;
    }

    // Auto-attach moves PGN from localStorage if available
    let pgnNotes = '';
    if (typeof window !== 'undefined' && classId) {
      try {
        const movesRaw = localStorage.getItem(`classroom_moves_${classId}`);
        if (movesRaw) {
          const moves = JSON.parse(movesRaw);
          if (Array.isArray(moves) && moves.length > 0) {
            pgnNotes = `\n\n--- IN-CLASS MOVES PLAYED ---\n${moves.join(' ')}`;
          }
        }
      } catch {}
    }

    const finalNotes = `[Topic: ${topicCovered}] ${sessionNotes.trim()}${pgnNotes}`;

    const attendanceArray = Object.entries(attendanceMap).map(([studentId, status]) => ({
      studentId,
      status,
    }));

    startTransition(async () => {
      const finalMins = Number(actualDuration) || durationMinutes || 45;
      const res = await completeClassSessionAction({
        classId,
        sessionNotes: finalNotes,
        topicCovered,
        recordingUrl: recordingUrl.trim() || undefined,
        actualDurationMinutes: finalMins,
        attendance: attendanceArray,
      });

      const notSaved = describeAttendanceFailures(res && res.success ? (res.data as any)?.attendance : null, (id) =>
        students.find((x) => x.id === id)?.name
      );
      if (res && res.success && notSaved) {
        // The class IS completed, but some attendance did not save — say so and keep the form open.
        setErrorMsg(`Class completed. ${notSaved} Fix it and press submit again.`);
      } else if (res && res.success) {
        playChessSound('victory');
        setDispatchSuccess(true);

        // Clear draft and start time
        if (typeof window !== 'undefined' && classId) {
          try {
            localStorage.removeItem(`completion_notes_draft_${classId}`);
            localStorage.removeItem(`class_start_time_${classId}`);
          } catch {}
        }

        setTimeout(() => {
          if (onCompleted) onCompleted(finalMins);
          onClose();
        }, 1500);
      } else {
        setErrorMsg(res?.error?.message || 'Failed to submit class completion report.');
      }
    });
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="📋 End & Complete Live Class Session">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="p-3 bg-indigo-50 border border-indigo-100 rounded-xl text-xs text-indigo-900 space-y-1">
          <p className="font-bold flex items-center gap-1.5 text-indigo-800">
            <span>🏁 Completing {className}</span>
          </p>
          <p className="text-[11px] text-indigo-700 leading-relaxed">
            Review student attendance, record real actual session duration, and submit coach lesson observations.
          </p>
        </div>

        {errorMsg && (
          <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs font-bold text-red-600">
            ⚠️ {errorMsg}
          </div>
        )}

        {dispatchSuccess && (
          <div className="p-3 bg-green-50 border border-green-200 rounded-xl text-xs font-bold text-green-700">
            ✅ Class Session Completed! Permanent attendance records saved & parent notifications dispatched.
          </div>
        )}

        {/* 1. Attendance Checklist */}
        <div className="space-y-2">
          <label className="block text-xs font-bold text-text-primary uppercase tracking-wider text-[10px]">
            1. Student Attendance Checklist ({students.length} Enrolled)
          </label>
          <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
            {students.length > 0 ? (
              students.map((st) => (
                <div key={st.id} className="p-2.5 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between gap-2 text-xs">
                  <div>
                    <p className="font-bold text-text-primary">{st.name}</p>
                    <p className="text-[10px] text-text-secondary">{st.email}</p>
                  </div>
                  <div className="flex items-center gap-1">
                    {(['PRESENT', 'LATE', 'LEFT_EARLY', 'ABSENT', 'EXCUSED'] as const).map((stt) => (
                      <button
                        key={stt}
                        type="button"
                        onClick={() => handleStatusChange(st.id, stt)}
                        className={`px-2 py-1 rounded-lg text-[10px] font-extrabold border transition ${
                          attendanceMap[st.id] === stt
                            ? stt === 'PRESENT'
                              ? 'bg-green-600 text-white border-green-700'
                              : stt === 'LATE' || stt === 'LEFT_EARLY'
                              ? 'bg-amber-500 text-white border-amber-600'
                              : stt === 'ABSENT'
                              ? 'bg-red-600 text-white border-red-700'
                              : 'bg-blue-600 text-white border-blue-700'
                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        {attendanceLabel(stt)}
                      </button>
                    ))}
                  </div>
                </div>
              ))
            ) : (
              <p className="text-xs text-text-secondary italic">No students mapped to this session.</p>
            )}
          </div>
        </div>

        {/* 2. Topic, Duration & Lesson Observations */}
        <div className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="md:col-span-2">
              <Input
                id="completion-topic"
                label="2. Primary Curriculum Topic Covered"
                placeholder="e.g. Sicilian Defense Dragon & Pawn Endgames"
                value={topicCovered}
                onChange={(e) => setTopicCovered(e.target.value)}
                required
              />
            </div>
            <div>
              <Input
                id="actual-duration"
                type="number"
                label="3. Real Duration (Min)"
                placeholder="45"
                value={actualDuration}
                onChange={(e) => setActualDuration(Math.max(1, Number(e.target.value)))}
                required
              />
            </div>
          </div>

          <div>
            <label htmlFor="completion-notes" className="block text-xs font-bold text-text-secondary mb-1">
              4. Coach Lesson Observations & Performance Summary *
            </label>
            <textarea
              id="completion-notes"
              rows={3}
              placeholder="e.g. Students demonstrated great tactical insight in the 3-ply puzzle drill. Leo struggled with knight forks — assigned extra homework."
              value={sessionNotes}
              onChange={(e) => handleNotesChange(e.target.value)}
              className="w-full px-3 py-2 border border-border rounded-xl text-xs font-semibold text-text-primary focus:outline-none focus:border-primary"
              required
            />
          </div>
        </div>

        {/* 3. Google Drive Recording Share Link */}
        <div>
          <Input
            id="completion-recording"
            label="5. Google Drive Class Recording Link (Optional)"
            placeholder="https://drive.google.com/file/d/1A2B3C.../view"
            value={recordingUrl}
            onChange={(e) => setRecordingUrl(e.target.value)}
          />
          <p className="text-[10px] text-text-secondary mt-1">
            Upload session video to Google Drive & paste the view link here. It will be submitted for Admin approval.
          </p>
        </div>

        {/* Parent Dispatch Footer Info */}
        <div className="p-2.5 bg-amber-50/80 border border-amber-200 rounded-xl text-[11px] text-amber-900 flex items-center gap-2">
          <span>📩</span>
          <span>Parent report email/WhatsApp will be dispatched automatically with attendance & coach notes.</span>
        </div>

        {/* Action Buttons */}
        <div className="flex justify-end gap-2.5 pt-2 border-t border-border">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 border border-border hover:bg-surface-light rounded-xl text-xs font-semibold"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isPending || dispatchSuccess}
            className="px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-xl text-xs font-bold transition-colors disabled:opacity-50"
          >
            {isPending ? 'Submitting Report...' : 'Complete & Dispatch Report'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
