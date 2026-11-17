/**
 * Regression tests: server actions are public HTTP endpoints, so each one that uses
 * service-role access must verify the caller's identity and role.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const session: { user: any } = { user: null };
const calls: string[] = [];

vi.mock('next/headers', () => ({ cookies: () => ({ getAll: () => [], get: () => undefined, set: () => {}, delete: () => {} }) }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/supabase/auth', () => ({
  getCurrentUser: async () => session.user,
  resolveTrustedRole: (r: any) => r,
}));
vi.mock('@/lib/storage', () => ({
  uploadFile: async () => { calls.push('uploadFile'); return { success: true, data: { path: 'p', publicUrl: 'u' } }; },
  getSignedUrl: async () => { calls.push('getSignedUrl'); return { success: true, data: 'signed' }; },
  deleteFile: async () => { calls.push('deleteFile'); return { success: true, data: true }; },
}));
vi.mock('@/utils/systemConfig', () => ({
  getSystemConfig: async () => ({}),
  saveSystemConfig: async () => { calls.push('saveSystemConfig'); return { success: true }; },
}));
vi.mock('@/lib/puzzles/puzzleBankService', () => ({
  getPuzzleBank: async () => { calls.push('getPuzzleBank'); return { success: true, data: { puzzles: [], total: 0 } }; },
  createPuzzleBankEntry: async () => ({ success: true }),
  bulkImportPuzzleBankEntries: async () => ({ success: true }),
  deletePuzzleBankEntry: async () => ({ success: true }),
  updatePuzzleBankEntry: async () => ({ success: true }),
  clearAllPuzzleBankEntries: async () => { calls.push('clearAllPuzzleBankEntries'); return true; },
}));
vi.mock('@/lib/curriculum/curriculumService', () => {
  const names = [
    'getCurriculumHierarchy', 'createProgram', 'updateProgram', 'createCourse', 'createChapter', 'createLesson',
    'saveTeachingPosition', 'duplicateLesson', 'reorderTeachingPositions', 'bulkImportPositions', 'addLessonMedia',
    'deleteLessonMedia', 'getTeachingTags', 'createTeachingTag', 'archiveEntity', 'clearAllFakeData',
    'saveVersionSnapshot', 'getVersionHistory',
  ];
  return Object.fromEntries(names.map((n) => [n, async () => { calls.push(`curriculum.${n}`); return {}; }]));
});

const user = (role: 'ADMIN' | 'COACH' | 'STUDENT', id = `${role.toLowerCase()}-1`) => ({ id, role, isActive: true, status: 'ACTIVE', email: `${id}@t.test` });

import { uploadFileAction, deleteFileAction, getSignedUrlAction } from '@/actions/storage';
import { setMaintenanceModeAction } from '@/actions/system';
import { clearAllPuzzlesAction, getPuzzleBankAction } from '@/actions/puzzles';
import { createProgramAction, clearAllFakeDataAction, fetchCurriculumHierarchyAction } from '@/actions/curriculum';

function fd(bucket: string) {
  const f = new FormData();
  f.append('file', new File(['x'], 'a.pdf', { type: 'application/pdf' }));
  f.append('bucket', bucket);
  f.append('path', 'some/path.pdf');
  return f;
}

beforeEach(() => {
  session.user = null;
  calls.length = 0;
});

describe('storage actions', () => {
  it('reject anonymous uploads, deletes and signing', async () => {
    expect((await uploadFileAction(fd('media'))).success).toBe(false);
    expect((await deleteFileAction('workbooks', 'x')).success).toBe(false);
    expect((await getSignedUrlAction('submissions', 'x')).success).toBe(false);
    expect(calls).toEqual([]);
  });
  it('let a student upload a homework submission only', async () => {
    session.user = user('STUDENT');
    expect((await uploadFileAction(fd('submissions'))).success).toBe(true);
    expect((await uploadFileAction(fd('workbooks'))).success).toBe(false);
    expect((await deleteFileAction('submissions', 'x')).success).toBe(false);
    expect((await getSignedUrlAction('certificates', 'x')).success).toBe(false);
    expect(calls).toEqual(['uploadFile']);
  });
  it('let coaches and admins manage files', async () => {
    session.user = user('COACH');
    expect((await uploadFileAction(fd('workbooks'))).success).toBe(true);
    session.user = user('ADMIN');
    expect((await deleteFileAction('media', 'x')).success).toBe(true);
  });
});

describe('maintenance mode', () => {
  it('only an admin can toggle it', async () => {
    session.user = user('COACH');
    expect((await setMaintenanceModeAction(true)).success).toBe(false);
    session.user = null;
    expect((await setMaintenanceModeAction(true)).success).toBe(false);
    expect(calls).not.toContain('saveSystemConfig');
    session.user = user('ADMIN');
    expect((await setMaintenanceModeAction(true)).success).toBe(true);
  });
});

describe('puzzle bank', () => {
  it('clearing every puzzle requires an admin', async () => {
    session.user = null;
    expect((await clearAllPuzzlesAction()).success).toBe(false);
    session.user = user('COACH');
    expect((await clearAllPuzzlesAction()).success).toBe(false);
    expect(calls).not.toContain('clearAllPuzzleBankEntries');
    session.user = user('ADMIN');
    expect((await clearAllPuzzlesAction()).success).toBe(true);
  });
  it('reading the bank (it contains solutions) requires staff', async () => {
    session.user = user('STUDENT');
    expect((await getPuzzleBankAction()).success).toBe(false);
    session.user = user('COACH');
    expect((await getPuzzleBankAction()).success).toBe(true);
  });
});

describe('curriculum', () => {
  it('writes and the "clear all" reset require an admin; coaches may read', async () => {
    session.user = null;
    expect((await createProgramAction('t')).success).toBe(false);
    expect((await clearAllFakeDataAction()).success).toBe(false);
    session.user = user('COACH');
    expect((await createProgramAction('t')).success).toBe(false);
    expect((await fetchCurriculumHierarchyAction()).success).toBe(true);
    expect(calls).not.toContain('curriculum.createProgram');
    expect(calls).not.toContain('curriculum.clearAllFakeData');
    session.user = user('ADMIN');
    expect((await createProgramAction('t')).success).toBe(true);
  });
});
