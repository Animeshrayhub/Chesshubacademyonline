/**
 * Browser-side replacement for `@/actions/classroom`: every call is sent to the harness server,
 * which runs the REAL server action as the user named by `?as=`.
 */
const as = new URLSearchParams(location.search).get('as') || 'coach';

function rpc(name: string) {
  return async (...args: any[]) => {
    const res = await fetch('/rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user': as },
      body: JSON.stringify({ name, args }),
    });
    return res.json();
  };
}

export const getCanonicalClassroomSnapshotAction = rpc('getCanonicalClassroomSnapshotAction');
export const mutateClassroomMoveAction = rpc('mutateClassroomMoveAction');
export const mutateClassroomUndoAction = rpc('mutateClassroomUndoAction');
export const mutateClassroomResetAction = rpc('mutateClassroomResetAction');
export const mutateClassroomLockAction = rpc('mutateClassroomLockAction');
export const mutateClassroomFreeMoveAction = rpc('mutateClassroomFreeMoveAction');
export const mutateClassroomPermissionAction = rpc('mutateClassroomPermissionAction');
export const mutateClassroomLoadPuzzleAction = rpc('mutateClassroomLoadPuzzleAction');
export const mutateClassroomRevealPuzzleSolutionAction = rpc('mutateClassroomRevealPuzzleSolutionAction');
export const mutateClassroomNextPuzzleAction = rpc('mutateClassroomNextPuzzleAction');
export const mutateClassroomSubmitPuzzleResultAction = rpc('mutateClassroomSubmitPuzzleResultAction');
export const mutateClassroomLoadGameAction = rpc('mutateClassroomLoadGameAction');
export const mutateClassroomLoadCurriculumAction = rpc('mutateClassroomLoadCurriculumAction');
export const mutateClassroomNavigateMoveAction = rpc('mutateClassroomNavigateMoveAction');
export const mutateClassroomSetDrawingAction = rpc('mutateClassroomSetDrawingAction');
export const mutateClassroomStartQuizAction = rpc('mutateClassroomStartQuizAction');
export const mutateClassroomCloseQuizAction = rpc('mutateClassroomCloseQuizAction');
export const mutateClassroomRevealQuizAction = rpc('mutateClassroomRevealQuizAction');
export const mutateClassroomSubmitQuizAnswerAction = rpc('mutateClassroomSubmitQuizAnswerAction');
export const mutateClassroomSubmitResponseAction = rpc('mutateClassroomSubmitResponseAction');
export const mutateClassroomSendChatAction = rpc('mutateClassroomSendChatAction');
export const mutateClassroomCreateBookmarkAction = rpc('mutateClassroomCreateBookmarkAction');
export const mutateClassroomRaiseHandAction = rpc('mutateClassroomRaiseHandAction');
export const mutateClassroomLowerStudentHandAction = rpc('mutateClassroomLowerStudentHandAction');
export const endClassroomSessionAction = rpc('endClassroomSessionAction');
export const getClassroomChatHistoryAction = rpc('getClassroomChatHistoryAction');
