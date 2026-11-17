'use server';

import { checkRole } from '@/lib/permissions';

import {
  getCurriculumHierarchy,
  createProgram,
  updateProgram,
  createCourse,
  createChapter,
  createLesson,
  saveTeachingPosition,
  duplicateLesson,
  reorderTeachingPositions,
  bulkImportPositions,
  addLessonMedia,
  deleteLessonMedia,
  getTeachingTags,
  createTeachingTag,
  archiveEntity,
  clearAllFakeData,
  saveVersionSnapshot,
  getVersionHistory,
} from '@/lib/curriculum/curriculumService';
import type { TeachingPosition, CurriculumLesson } from '@/types/curriculum.types';

export async function fetchCurriculumHierarchyAction(includeArchived = false) {
  {
    const auth = await checkRole(['ADMIN', 'COACH']);
    if (!auth.ok) return { success: false as const, error: auth.message };
  }
  try {
    const programs = await getCurriculumHierarchy(includeArchived);
    return { success: true, data: programs };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to fetch curriculum' };
  }
}

export async function createProgramAction(title: string, description?: string, targetLevel?: any) {
  {
    const auth = await checkRole(['ADMIN']);
    if (!auth.ok) return { success: false as const, error: auth.message };
  }
  try {
    const program = await createProgram({ title, description, targetLevel });
    return { success: true, data: program };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to create program' };
  }
}

export async function updateProgramAction(programId: string, data: any) {
  {
    const auth = await checkRole(['ADMIN']);
    if (!auth.ok) return { success: false as const, error: auth.message };
  }
  try {
    const program = await updateProgram(programId, data);
    return { success: true, data: program };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to update program' };
  }
}

export async function createCourseAction(programId: string, title: string, description?: string) {
  {
    const auth = await checkRole(['ADMIN']);
    if (!auth.ok) return { success: false as const, error: auth.message };
  }
  try {
    const course = await createCourse(programId, { title, description });
    return { success: true, data: course };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to create course' };
  }
}

export async function createChapterAction(courseId: string, title: string, description?: string) {
  {
    const auth = await checkRole(['ADMIN']);
    if (!auth.ok) return { success: false as const, error: auth.message };
  }
  try {
    const chapter = await createChapter(courseId, { title, description });
    return { success: true, data: chapter };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to create chapter' };
  }
}

export async function createLessonAction(chapterId: string, title: string, description?: string, options?: Partial<CurriculumLesson>) {
  {
    const auth = await checkRole(['ADMIN']);
    if (!auth.ok) return { success: false as const, error: auth.message };
  }
  try {
    const lesson = await createLesson(chapterId, { title, description, ...options });
    return { success: true, data: lesson };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to create lesson' };
  }
}

export async function saveTeachingPositionAction(lessonId: string, positionData: Partial<TeachingPosition>) {
  {
    const auth = await checkRole(['ADMIN']);
    if (!auth.ok) return { success: false as const, error: auth.message };
  }
  try {
    const pos = await saveTeachingPosition(lessonId, positionData);
    return { success: true, data: pos };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to save position' };
  }
}

export async function bulkImportPositionsAction(
  lessonId: string,
  importType: 'pgn' | 'fen' | 'csv',
  importText: string
) {
  {
    const auth = await checkRole(['ADMIN']);
    if (!auth.ok) return { success: false as const, error: auth.message };
  }
  try {
    const positions = await bulkImportPositions(lessonId, importType, importText);
    return { success: true, count: positions.length, data: positions };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to import positions' };
  }
}

export async function duplicateLessonAction(lessonId: string) {
  {
    const auth = await checkRole(['ADMIN']);
    if (!auth.ok) return { success: false as const, error: auth.message };
  }
  try {
    const dup = await duplicateLesson(lessonId);
    return { success: true, data: dup };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to duplicate lesson' };
  }
}

export async function reorderPositionsAction(lessonId: string, positionIds: string[]) {
  {
    const auth = await checkRole(['ADMIN']);
    if (!auth.ok) return { success: false as const, error: auth.message };
  }
  try {
    const ok = await reorderTeachingPositions(lessonId, positionIds);
    return { success: ok };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to reorder positions' };
  }
}

export async function addLessonMediaAction(
  lessonId: string,
  mediaData: { type: 'pdf' | 'video' | 'image'; title: string; url: string; sizeBytes?: number }
) {
  {
    const auth = await checkRole(['ADMIN']);
    if (!auth.ok) return { success: false as const, error: auth.message };
  }
  try {
    const media = await addLessonMedia(lessonId, mediaData);
    return { success: true, data: media };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to add media' };
  }
}

export async function deleteLessonMediaAction(mediaId: string) {
  {
    const auth = await checkRole(['ADMIN']);
    if (!auth.ok) return { success: false as const, error: auth.message };
  }
  try {
    const ok = await deleteLessonMedia(mediaId);
    return { success: ok };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to delete media' };
  }
}

export async function fetchTeachingTagsAction() {
  {
    const auth = await checkRole(['ADMIN', 'COACH']);
    if (!auth.ok) return { success: false as const, error: auth.message };
  }
  try {
    const tags = await getTeachingTags();
    return { success: true, data: tags };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to fetch tags' };
  }
}

export async function createTeachingTagAction(name: string, color?: string) {
  {
    const auth = await checkRole(['ADMIN']);
    if (!auth.ok) return { success: false as const, error: auth.message };
  }
  try {
    const tag = await createTeachingTag(name, color);
    return { success: true, data: tag };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to create tag' };
  }
}

export async function archiveEntityAction(
  entityType: 'program' | 'course' | 'chapter' | 'lesson' | 'position',
  entityId: string
) {
  {
    const auth = await checkRole(['ADMIN']);
    if (!auth.ok) return { success: false as const, error: auth.message };
  }
  try {
    const ok = await archiveEntity(entityType, entityId);
    return { success: ok };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to archive entity' };
  }
}

export async function saveVersionSnapshotAction(
  entityType: 'program' | 'course' | 'chapter' | 'lesson' | 'position',
  entityId: string,
  snapshot: any
) {
  {
    const auth = await checkRole(['ADMIN']);
    if (!auth.ok) return { success: false as const, error: auth.message };
  }
  try {
    const ver = await saveVersionSnapshot(entityType, entityId, snapshot);
    return { success: true, data: ver };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to save version snapshot' };
  }
}

export async function fetchVersionHistoryAction(entityId: string) {
  {
    const auth = await checkRole(['ADMIN', 'COACH']);
    if (!auth.ok) return { success: false as const, error: auth.message };
  }
  try {
    const history = await getVersionHistory(entityId);
    return { success: true, data: history };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to fetch version history' };
  }
}

export async function clearAllFakeDataAction() {
  {
    const auth = await checkRole(['ADMIN']);
    if (!auth.ok) return { success: false as const, error: auth.message };
  }
  try {
    const ok = await clearAllFakeData();
    return { success: ok };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to clear fake data' };
  }
}
