/**
 * Regression tests for the payment hardening (no real Cashfree or Supabase calls).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'node:crypto';

// ---- verify-order route ------------------------------------------------------
const db: { order: any; couponCalls: number; grantCalls: number } = { order: null, couponCalls: 0, grantCalls: 0 };

function ordersTable() {
  const filters: Array<[string, string, any]> = [];
  let pendingUpdate: any = null;
  const matches = () =>
    db.order &&
    filters.every(([op, col, val]) => (op === 'eq' ? db.order[col] === val : db.order[col] !== val));
  const api: any = {
    select: () => (pendingUpdate ? runUpdate() : api),
    eq: (c: string, v: any) => { filters.push(['eq', c, v]); return api; },
    neq: (c: string, v: any) => { filters.push(['neq', c, v]); return api; },
    maybeSingle: async () => ({ data: matches() ? { ...db.order } : null, error: null }),
    update: (patch: any) => { pendingUpdate = patch; return api; },
    then: undefined,
  };
  async function runUpdate() {
    if (matches()) {
      Object.assign(db.order, pendingUpdate);
      return { data: [{ order_id: db.order.order_id }], error: null };
    }
    return { data: [], error: null };
  }
  return api;
}

vi.mock('@/lib/supabase/admin', () => ({ createSupabaseAdmin: () => ({ from: () => ordersTable() }) }));
vi.mock('@/lib/payment/cashfree', async (orig) => ({
  ...(await orig<any>()),
  fetchCashfreeOrder: async (id: string) => ({ order_id: id, order_status: 'PAID' }),
}));
vi.mock('@/lib/payment/coupons', () => ({ recordCouponRedemption: async () => { db.couponCalls++; } }));
vi.mock('@/lib/payment/entitlements', () => ({
  grantStudentEntitlement: async () => { db.grantCalls++; return { entitlement: db.grantCalls === 1 ? {} : null }; },
}));

import { POST as verifyOrder } from '@/app/api/payment/verify-order/route';

const call = (orderId: string) =>
  verifyOrder(new Request('http://t/api/payment/verify-order', { method: 'POST', body: JSON.stringify({ orderId }) }));

beforeEach(() => {
  db.couponCalls = 0;
  db.grantCalls = 0;
});

describe('POST /api/payment/verify-order', () => {
  it('counts a coupon exactly once no matter how often verification is called', async () => {
    db.order = { order_id: 'o1', order_status: 'PENDING', coupon_code: 'SAVE10', is_guest: false, student_profile_id: 'sp1', session_count: 8 };
    for (let i = 0; i < 5; i++) await call('o1');
    expect(db.order.order_status).toBe('PAID');
    expect(db.couponCalls).toBe(1);
  });

  it('does not count a coupon again for an order that was already PAID (e.g. by the webhook)', async () => {
    db.order = { order_id: 'o2', order_status: 'PAID', coupon_code: 'SAVE10', is_guest: true, student_profile_id: null };
    await call('o2');
    await call('o2');
    expect(db.couponCalls).toBe(0);
  });

  it("does not return the guest's name or email to an unauthenticated caller", async () => {
    db.order = {
      order_id: 'o3', order_status: 'PENDING', is_guest: true, student_profile_id: null,
      student_name: 'Child Name', customer_email: 'parent@example.test', package_name: 'Pack', session_count: 4, order_amount: 100,
    };
    const body = await (await call('o3')).json();
    expect(body.success).toBe(true);
    expect(JSON.stringify(body)).not.toContain('Child Name');
    expect(JSON.stringify(body)).not.toContain('parent@example.test');
  });
});

// ---- cashfree.ts fail-closed behaviour ----------------------------------------
describe('Cashfree helpers fail closed', () => {
  it('missing credentials in production never produce a mock PAID order', async () => {
    vi.resetModules();
    vi.doUnmock('@/lib/payment/cashfree');
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('CASHFREE_APP_ID', '');
    vi.stubEnv('CASHFREE_SECRET_KEY', '');
    const cf = await import('@/lib/payment/cashfree');
    expect(await cf.fetchCashfreeOrder('o9')).toBeNull();
    vi.unstubAllEnvs();
  });

  it('webhook signatures: rejected without a secret, rejected when forged, accepted when valid', async () => {
    vi.resetModules();
    vi.doUnmock('@/lib/payment/cashfree');
    vi.stubEnv('CASHFREE_SECRET_KEY', '');
    let cf = await import('@/lib/payment/cashfree');
    expect(cf.verifyCashfreeWebhookSignature('anything', '{"a":1}', '1700000000')).toBe(false);

    vi.resetModules();
    vi.stubEnv('CASHFREE_SECRET_KEY', 'test-cashfree-secret');
    cf = await import('@/lib/payment/cashfree');
    const body = '{"data":{"order":{"order_id":"o1"}}}';
    const ts = '1700000000';
    const good = crypto.createHmac('sha256', 'test-cashfree-secret').update(ts + body).digest('base64');
    expect(cf.verifyCashfreeWebhookSignature(good, body, ts)).toBe(true);
    expect(cf.verifyCashfreeWebhookSignature(good.replace(/.$/, good.endsWith('A') ? 'B' : 'A'), body, ts)).toBe(false);
    expect(cf.verifyCashfreeWebhookSignature(good, body + ' ', ts)).toBe(false);
    vi.unstubAllEnvs();
  });
});
