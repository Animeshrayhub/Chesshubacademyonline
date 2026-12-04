import React from 'react';
import { createRoot } from 'react-dom/client';
import { ClassroomStateProvider, useClassroomState } from '@/components/classroom-v2/ClassroomStateProvider';
import ClassroomShell from '@/components/classroom-v2/ClassroomShell';

const as = new URLSearchParams(location.search).get('as') || 'coach';

/** Publishes what this browser currently believes, so the test script can compare both sessions. */
function Probe() {
  const c = useClassroomState();
  // every distinct number of moves this browser has displayed, in order (to prove a move was shown, then taken back)
  const hist: number[] = ((window as any).__hist ??= []);
  if (hist[hist.length - 1] !== c.snapshot.board.moves.length) hist.push(c.snapshot.board.moves.length);
  (window as any).__classroom = {
    fen: c.snapshot.board.fen,
    initialFen: c.snapshot.board.initialFen,
    study: !!(c.snapshot.game || c.snapshot.curriculum || c.snapshot.puzzle),
    moves: c.snapshot.board.moves.map((m: any) => m.san),
    idx: c.snapshot.board.currentMoveIndex,
    pgn: c.snapshot.board.pgn,
    version: c.snapshot.version,
    connection: c.connectionState,
    messages: c.messages.map((m) => ({ id: m.id, text: m.message, from: m.senderName, status: m.status, isPrivate: m.isPrivate })),
    error: c.errorMessage,
    canMove: c.canMove,
  };
  return null;
}

async function start() {
  const res = await fetch(`/boot?as=${as}`);
  const boot = await res.json();
  const root = createRoot(document.getElementById('root')!);
  if (!res.ok) {
    (window as any).__denied = boot;
    root.render(<div data-testid="denied">Access denied: {boot.error}</div>);
    return;
  }
  root.render(
    <ClassroomStateProvider
      initialSnapshot={boot.snapshot}
      classId={boot.classId}
      sessionId={boot.sessionId}
      userId={boot.userId}
      userName={boot.userName}
      role={boot.role}
      students={boot.students}
      coachName={boot.coachName}
    >
      <Probe />
      <ClassroomShell
        classId={boot.classId}
        sessionId={boot.sessionId}
        zoomMeetingId="123456789"
        coachName={boot.coachName}
        scheduledStart={boot.snapshot.scheduledStart}
        durationMinutes={60}
        videoProvider="ZOOM"
        meetingUrl=""
      />
    </ClassroomStateProvider>
  );
}
start();
