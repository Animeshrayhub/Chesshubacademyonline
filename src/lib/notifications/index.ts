'use server';

/**
 * src/lib/notifications/index.ts
 *
 * Server-side notification operations.
 * Provides: unread count, list, mark read, mark all read.
 *
 * RLS: the existing "Access own notifications" policy (user_id = auth.uid())
 *      covers all operations. Admin client used to bypass RLS only for
 *      fan-out writes (handled in events lib).
 */

import { createSupabaseAdmin } from '../supabase/admin';
import { getCurrentUser } from '../supabase/auth';
import { DatabaseError, InternalServerError, AuthenticationError, type Result } from '../errors';
import type { DbNotification } from '@/types/events';

// ─── Get unread count for the current user ────────────────────────────────────

export async function getUnreadNotificationCount(): Promise<number> {
  try {
    const user = await getCurrentUser();
    if (!user) return 0;

    const admin = createSupabaseAdmin();
    const { count, error } = await admin
      .from('notifications')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', user.id)
      .eq('is_read', false)
      .is('archived_at', null);

    if (error) return 0;
    return count ?? 0;
  } catch {
    return 0;
  }
}

// ─── List notifications for current user ─────────────────────────────────────

export async function listNotifications(limit = 20): Promise<Result<DbNotification[]>> {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return { success: false, error: new AuthenticationError('Not authenticated') };
    }

    const admin = createSupabaseAdmin();
    const { data, error } = await admin
      .from('notifications')
      .select('*')
      .eq('user_id', user.id)
      .is('archived_at', null)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) {
      return { success: false, error: new DatabaseError('Failed to fetch notifications', error) };
    }

    return { success: true, data: (data ?? []) as DbNotification[] };
  } catch (err) {
    return {
      success: false,
      error: new InternalServerError(err instanceof Error ? err.message : 'Unknown error'),
    };
  }
}

// ─── Mark a single notification as read ──────────────────────────────────────

export async function markNotificationRead(notificationId: string): Promise<Result<void>> {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return { success: false, error: new AuthenticationError('Not authenticated') };
    }

    const admin = createSupabaseAdmin();
    const now = new Date().toISOString();

    const { error } = await admin
      .from('notifications')
      .update({ is_read: true, read_at: now, updated_at: now })
      .eq('id', notificationId)
      .eq('user_id', user.id); // Security: only own notifications

    if (error) {
      return { success: false, error: new DatabaseError('Failed to mark notification as read', error) };
    }

    return { success: true, data: undefined };
  } catch (err) {
    return {
      success: false,
      error: new InternalServerError(err instanceof Error ? err.message : 'Unknown error'),
    };
  }
}

// ─── Mark all notifications as read ──────────────────────────────────────────

export async function markAllNotificationsRead(): Promise<Result<void>> {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return { success: false, error: new AuthenticationError('Not authenticated') };
    }

    const admin = createSupabaseAdmin();
    const now = new Date().toISOString();

    const { error } = await admin
      .from('notifications')
      .update({ is_read: true, read_at: now, updated_at: now })
      .eq('user_id', user.id)
      .eq('is_read', false)
      .is('archived_at', null);

    if (error) {
      return { success: false, error: new DatabaseError('Failed to mark all notifications as read', error) };
    }

    return { success: true, data: undefined };
  } catch (err) {
    return {
      success: false,
      error: new InternalServerError(err instanceof Error ? err.message : 'Unknown error'),
    };
  }
}

export type CoachingReminderTrigger =
  | 'SESSION_LOW_3'
  | 'SESSION_LOW_1'
  | 'SESSION_EXHAUSTED'
  | 'PAYMENT_PENDING'
  | 'PAYMENT_SUCCESS'
  | 'PACKAGE_ACTIVATED'
  | 'UPCOMING_CLASS';

/**
 * Creates an in-app coaching notification with idempotency to prevent duplicate reminders.
 */
export async function createCoachingReminderNotification(params: {
  userId: string;
  trigger: CoachingReminderTrigger;
  title: string;
  body: string;
  linkUrl?: string;
  referenceId?: string;
}): Promise<Result<boolean>> {
  try {
    // SECURITY: this module is 'use server', so this export is a public endpoint.
    // Only an administrator may create notifications for arbitrary users.
    const caller = await getCurrentUser();
    if (!caller || caller.role !== 'ADMIN' || !caller.isActive) {
      return { success: false, error: new InternalServerError('Not permitted') };
    }
    const admin = createSupabaseAdmin();
    const { userId, trigger, title, body, linkUrl, referenceId } = params;

    // Check if notification for this trigger & reference was already sent recently (within 7 days)
    if (referenceId) {
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const { data: existing } = await admin
        .from('notifications')
        .select('id')
        .eq('user_id', userId)
        .eq('type', trigger)
        .gte('created_at', sevenDaysAgo)
        .maybeSingle();

      if (existing) {
        return { success: true, data: false }; // Prevent duplicate
      }
    }

    const { error } = await admin.from('notifications').insert({
      user_id: userId,
      type: trigger,
      title,
      body,
      link_url: linkUrl || '/dashboard/student/games',
      is_read: false,
      created_at: new Date().toISOString(),
    });

    if (error) {
      return { success: false, error: new DatabaseError('Failed to create notification', error) };
    }

    return { success: true, data: true };
  } catch (err: any) {
    return {
      success: false,
      error: new InternalServerError(err instanceof Error ? err.message : 'Unknown error'),
    };
  }
}

