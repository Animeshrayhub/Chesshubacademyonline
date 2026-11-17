'use server';

import * as storageService from '@/lib/storage';
import { getCurrentUser } from '@/lib/supabase/auth';

type Bucket = 'media' | 'workbooks' | 'submissions' | 'certificates';

/**
 * SECURITY: storage actions run with service-role privileges, so every call must be
 * made by a verified, active user. Students may only upload homework submissions;
 * all other buckets and all deletes/signing are limited to coaches and admins.
 */
async function requireStorageAccess(bucket: Bucket, operation: 'upload' | 'sign' | 'delete') {
  const user = await getCurrentUser();
  if (!user || !user.isActive) {
    return { ok: false as const, error: { message: 'Please log in to continue.', code: 'UNAUTHENTICATED' } };
  }
  const isStaff = user.role === 'ADMIN' || user.role === 'COACH';
  const studentUploadAllowed = user.role === 'STUDENT' && operation === 'upload' && bucket === 'submissions';
  if (!isStaff && !studentUploadAllowed) {
    return { ok: false as const, error: { message: 'You do not have permission for this file operation.', code: 'FORBIDDEN' } };
  }
  return { ok: true as const, user };
}

export async function uploadFileAction(formData: FormData) {
  try {
    const file = formData.get('file') as File | null;
    const bucket = formData.get('bucket') as 'media' | 'workbooks' | 'submissions' | 'certificates' | null;
    const path = formData.get('path') as string | null;

    if (!file || !bucket || !path) {
      return { success: false, error: { message: 'Missing file, bucket, or path parameters.' } };
    }

    const access = await requireStorageAccess(bucket, 'upload');
    if (!access.ok) {
      return { success: false as const, error: access.error };
    }

    // Convert file to buffer
    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const result = await storageService.uploadFile(bucket, path, buffer, file.type);
    if (!result.success) {
      return {
        success: false as const,
        error: {
          message: result.error?.message || 'Storage upload failed.',
          code: (result.error as any)?.code || 'STORAGE_ERROR',
        },
      };
    }

    return {
      success: true as const,
      data: {
        path: result.data.path,
        publicUrl: result.data.publicUrl,
      },
    };
  } catch (error: any) {
    return { success: false as const, error: { message: error?.message || 'Unknown server error during file upload.' } };
  }
}

export async function getSignedUrlAction(
  bucket: 'workbooks' | 'submissions' | 'certificates',
  path: string,
  expiresInSeconds?: number
) {
  const access = await requireStorageAccess(bucket, 'sign');
  if (!access.ok) {
    return { success: false, error: access.error };
  }
  const result = await storageService.getSignedUrl(bucket, path, expiresInSeconds);
  return JSON.parse(JSON.stringify(result));
}

export async function deleteFileAction(
  bucket: 'media' | 'workbooks' | 'submissions' | 'certificates',
  path: string
) {
  const access = await requireStorageAccess(bucket, 'delete');
  if (!access.ok) {
    return { success: false, error: access.error };
  }
  const result = await storageService.deleteFile(bucket, path);
  return JSON.parse(JSON.stringify(result));
}
