'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import CashfreeCheckoutButton from '@/components/payment/CashfreeCheckoutButton';
import { COACHING_PACKAGES_LIST, PackageId } from '@/constants/PRICING';
import type { StudentSessionEntitlementRecord } from '@/types/cashfree';

interface StudentCoachingHubProps {
  initialBalance: {
    totalPurchased: number;
    totalRemaining: number;
    activePackagesCount: number;
    entitlements: StudentSessionEntitlementRecord[];
  };
  initialDeductions: any[];
  studentProfileId: string;
}

export default function StudentCoachingHub({
  initialBalance,
  initialDeductions,
  studentProfileId,
}: StudentCoachingHubProps) {
  const [balance, setBalance] = useState(initialBalance);
  const [deductions, setDeductions] = useState<any[]>(initialDeductions);
  const [activeTab, setActiveTab] = useState<'packages' | 'ledger' | 'upi'>('packages');

  // Manual UPI State
  const [selectedUpiPkg, setSelectedUpiPkg] = useState<PackageId>('starter');
  const [upiRefInput, setUpiRefInput] = useState('');
  const [upiProofUrl, setUpiProofUrl] = useState('');
  const [upiNotes, setUpiNotes] = useState('');
  const [submittingUpi, setSubmittingUpi] = useState(false);
  const [upiSubmitSuccess, setUpiSubmitSuccess] = useState<string | null>(null);
  const [upiSubmitError, setUpiSubmitError] = useState<string | null>(null);

  const isExhausted = balance.totalRemaining <= 0;
  const completedSessions = Math.max(0, balance.totalPurchased - balance.totalRemaining);

  const handleManualUpiSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setUpiSubmitError(null);
    setUpiSubmitSuccess(null);
    setSubmittingUpi(true);

    try {
      const res = await fetch('/api/payment/manual-upi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          packageId: selectedUpiPkg,
          upiReference: upiRefInput.trim(),
          proofUrl: upiProofUrl.trim() || undefined,
          notes: upiNotes.trim() || undefined,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Submission failed.');
      }

      setUpiSubmitSuccess(data.message || 'Payment reference submitted successfully for admin verification.');
      setUpiRefInput('');
      setUpiProofUrl('');
      setUpiNotes('');
    } catch (err: any) {
      setUpiSubmitError(err.message || 'Failed to submit payment details.');
    } finally {
      setSubmittingUpi(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* ── WALLET SUMMARY HERO BANNER ────────────────────────────────────────── */}
      <div className={`p-6 sm:p-8 rounded-3xl border shadow-2xl relative overflow-hidden transition-all ${
        isExhausted
          ? 'bg-gradient-to-br from-rose-950/40 via-slate-900 to-slate-950 border-rose-500/30'
          : 'bg-gradient-to-br from-slate-900 via-slate-900 to-slate-950 border-slate-800'
      }`}>
        <div className="pointer-events-none absolute -top-24 -right-24 w-60 h-60 bg-amber-500/10 rounded-full blur-3xl" />
        
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6 relative">
          <div className="flex items-start gap-4">
            <div className={`w-16 h-16 rounded-2xl flex items-center justify-center text-3xl border flex-shrink-0 shadow-inner ${
              isExhausted
                ? 'bg-rose-500/10 border-rose-500/30 text-rose-400'
                : 'bg-amber-500/10 border-amber-500/30 text-amber-400'
            }`}>
              {isExhausted ? '⚠️' : '🪙'}
            </div>
            <div>
              <div className="flex items-center gap-2 mb-1">
                <span className={`text-[10px] font-extrabold uppercase tracking-widest px-2.5 py-0.5 rounded-full border ${
                  isExhausted
                    ? 'bg-rose-500/15 text-rose-400 border-rose-500/30'
                    : 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                }`}>
                  {isExhausted ? 'Renewal Required' : 'Active Coaching Account'}
                </span>
                <span className="text-xs text-slate-400">• 1-on-1 Grandmaster Coaching</span>
              </div>
              <h1 className="text-2xl sm:text-3xl font-heading font-black text-white">
                My Coaching &amp; Session Wallet
              </h1>
              <p className="text-xs text-slate-300 mt-1 max-w-2xl leading-relaxed">
                {isExhausted
                  ? 'Your prepaid session balance has reached zero. Your profile, puzzle trainer, game history, and saved games remain completely open. Purchase a new package below to unlock upcoming live classes.'
                  : `You have ${balance.totalRemaining} confirmed 1-on-1 sessions remaining. Credits are deducted atomically only when your coach confirms attendance.`}
              </p>
            </div>
          </div>

          {/* Quick Action Badges */}
          <div className="flex items-center gap-4 bg-slate-950/80 border border-slate-800 p-4 rounded-2xl flex-shrink-0 self-start lg:self-auto">
            <div>
              <span className="text-[10px] text-slate-400 uppercase font-extrabold tracking-wider block">Remaining Balance</span>
              <div className="flex items-baseline gap-1 mt-0.5">
                <span className={`text-3xl font-black ${isExhausted ? 'text-rose-400' : 'text-emerald-400'}`}>
                  {balance.totalRemaining}
                </span>
                <span className="text-xs text-slate-400 font-medium">sessions</span>
              </div>
            </div>
            <div className="h-10 w-[1px] bg-slate-800 mx-1" />
            <div className="text-right">
              <span className="text-[10px] text-slate-400 uppercase font-extrabold tracking-wider block">Completed</span>
              <span className="text-2xl font-bold text-slate-200 mt-0.5 block font-mono">
                {completedSessions}
              </span>
            </div>
          </div>
        </div>

        {/* Navigation Tabs for Coaching Page */}
        <div className="flex items-center gap-2 mt-8 pt-5 border-t border-slate-800 overflow-x-auto no-scrollbar">
          {[
            { id: 'packages', label: 'Coaching Packages (Cashfree Checkout)', icon: '⚡' },
            { id: 'ledger', label: `Attendance Deductions Ledger (${deductions.length})`, icon: '📋' },
            { id: 'upi', label: 'Manual UPI Payment / Transfer', icon: '📱' },
          ].map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id as any)}
                className={`px-4 py-2.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap flex items-center gap-2 ${
                  isActive
                    ? 'bg-amber-500 text-slate-950 shadow-gold'
                    : 'bg-slate-950/60 text-slate-400 hover:text-white hover:bg-slate-800/80 border border-slate-800'
                }`}
              >
                <span>{tab.icon}</span>
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* ── TAB 1: COACHING PACKAGES & INSTANT CHECKOUT ───────────────────────── */}
      {activeTab === 'packages' && (
        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg font-bold text-white flex items-center gap-2">
                <span>⚡</span>
                <span>Prepaid 1-on-1 Coaching Packages</span>
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Instant credit via Cashfree Secure Gateway. UPI, Cards, NetBanking, and EMI supported.
              </p>
            </div>
            <span className="hidden sm:inline-block text-xs font-semibold text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-3 py-1 rounded-full">
              ✓ 100% Guaranteed Session Delivery
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {COACHING_PACKAGES_LIST.map((pkg) => {
              const perSession = Math.round(pkg.amount / pkg.sessions);
              return (
                <div
                  key={pkg.id}
                  className="bg-slate-900 border border-slate-800 hover:border-amber-500/50 rounded-3xl p-6 shadow-2xl flex flex-col justify-between gap-6 transition-all relative overflow-hidden group"
                >
                  {(pkg as any).popular && (
                    <span className="absolute top-4 right-4 bg-amber-500 text-slate-950 text-[10px] font-extrabold uppercase tracking-wider px-2.5 py-0.5 rounded-full shadow-gold">
                      Most Popular
                    </span>
                  )}

                  <div className="space-y-4">
                    <div>
                      <h3 className="font-heading font-black text-xl text-white group-hover:text-amber-400 transition-colors">
                        {pkg.name}
                      </h3>
                      <p className="text-xs text-slate-400 mt-1">{pkg.description}</p>
                    </div>

                    <div className="pt-3 border-t border-slate-800">
                      <div className="flex items-baseline gap-1">
                        <span className="text-3xl font-black text-white">₹{pkg.amount.toLocaleString('en-IN')}</span>
                        <span className="text-xs text-slate-400 font-medium">all-inclusive</span>
                      </div>
                      <span className="text-xs text-amber-400 font-bold block mt-1">
                        ₹{perSession} per 1-on-1 session ({pkg.sessions} total)
                      </span>
                    </div>

                    <div className="pt-2 border-t border-slate-800/80">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-2">
                        Included Features:
                      </span>
                      <ul className="space-y-2 text-xs text-slate-300">
                        {pkg.features.map((f, i) => (
                          <li key={i} className="flex items-start gap-2">
                            <span className="text-emerald-400 font-bold flex-shrink-0 mt-0.5">✓</span>
                            <span className="leading-tight">{f}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>

                  <CashfreeCheckoutButton
                    packageId={pkg.id}
                    packageName={pkg.name}
                    amount={pkg.amount}
                    sessions={pkg.sessions}
                    currency="INR"
                    buttonText={`Pay ₹${pkg.amount.toLocaleString('en-IN')} with Cashfree →`}
                    className="w-full py-3.5 bg-gradient-to-r from-amber-500 via-amber-400 to-amber-500 hover:brightness-110 active:scale-[0.99] text-slate-950 font-black rounded-xl text-xs sm:text-sm transition-all shadow-[0_4px_20px_rgba(245,158,11,0.25)] flex items-center justify-center gap-1.5"
                  />
                </div>
              );
            })}
          </div>

          {/* Trust Guarantees */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-4">
            <div className="p-4 bg-slate-950 border border-slate-800 rounded-2xl flex items-center gap-3">
              <span className="text-2xl">🔒</span>
              <div>
                <h4 className="text-xs font-bold text-white">256-Bit SSL Encrypted</h4>
                <p className="text-[11px] text-slate-400">Processed securely via official Cashfree Gateway.</p>
              </div>
            </div>
            <div className="p-4 bg-slate-950 border border-slate-800 rounded-2xl flex items-center gap-3">
              <span className="text-2xl">⚡</span>
              <div>
                <h4 className="text-xs font-bold text-white">Instant Wallet Credit</h4>
                <p className="text-[11px] text-slate-400">Sessions are immediately added to your balance.</p>
              </div>
            </div>
            <div className="p-4 bg-slate-950 border border-slate-800 rounded-2xl flex items-center gap-3">
              <span className="text-2xl">🔄</span>
              <div>
                <h4 className="text-xs font-bold text-white">Flexible Rescheduling</h4>
                <p className="text-[11px] text-slate-400">Free 24h rescheduling directly with assigned coach.</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── TAB 2: ATTENDANCE & DEDUCTIONS LEDGER ─────────────────────────────── */}
      {activeTab === 'ledger' && (
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 shadow-2xl space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800 pb-4">
            <div>
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <span>📋</span>
                <span>Session Deduction &amp; Attendance History</span>
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Every deduction is recorded atomically when attendance is confirmed by your assigned coach.
              </p>
            </div>
            <span className="text-xs text-slate-400 font-mono">
              Total Recorded Deductions: {deductions.length}
            </span>
          </div>

          {deductions.length === 0 ? (
            <div className="text-center py-12 space-y-3">
              <div className="text-4xl">📜</div>
              <h3 className="text-sm font-bold text-white">No Deductions Recorded Yet</h3>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                When you attend a scheduled class and your coach confirms attendance, the record and session debit will appear here in real-time.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400 uppercase text-[10px] tracking-wider">
                    <th className="py-3 px-4">Date &amp; Time</th>
                    <th className="py-3 px-4">Reason / Class</th>
                    <th className="py-3 px-4">Coach</th>
                    <th className="py-3 px-4 text-center">Sessions Debited</th>
                    <th className="py-3 px-4 text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {deductions.map((d: any) => (
                    <tr key={d.id} className="hover:bg-slate-800/40 transition-colors">
                      <td className="py-3 px-4 text-slate-300 font-mono text-[11px]">
                        {new Date(d.confirmed_at || d.created_at).toLocaleString()}
                      </td>
                      <td className="py-3 px-4 text-white font-medium">
                        {d.reason === 'CLASS_ATTENDANCE' ? 'Live 1-on-1 Class Attendance' : (d.reason || 'Session Deduction')}
                      </td>
                      <td className="py-3 px-4 text-slate-400">
                        {d.coach_id ? 'Assigned Coach' : 'Academy Staff'}
                      </td>
                      <td className="py-3 px-4 text-center font-bold text-rose-400">
                        -{d.sessions_deducted || 1}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                          Confirmed
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ── TAB 3: MANUAL UPI SUBMISSION ─────────────────────────────────────── */}
      {activeTab === 'upi' && (
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 sm:p-8 shadow-2xl max-w-2xl mx-auto space-y-6">
          <div className="border-b border-slate-800 pb-4">
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <span>📱</span>
              <span>Manual UPI Payment Submission</span>
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              Prefer transferring directly via Google Pay, PhonePe, or Paytm? Pay to our official UPI ID and submit your 12-digit UTR reference below.
            </p>
          </div>

          <div className="p-4 bg-slate-950 border border-slate-800 rounded-2xl space-y-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-amber-400 block">
              Official Academy UPI Address:
            </span>
            <div className="flex items-center justify-between bg-slate-900 border border-slate-800 rounded-xl px-4 py-2.5">
              <span className="font-mono text-sm text-white font-bold select-all">
                chesshubacademy@upi
              </span>
              <span className="text-[10px] text-slate-400 font-bold uppercase bg-slate-800 px-2 py-0.5 rounded-md">
                Verified Merchant
              </span>
            </div>
            <p className="text-[11px] text-slate-400 mt-1">
              Transfer the exact package amount, copy the 12-digit transaction ID / UTR, and submit below for immediate admin review.
            </p>
          </div>

          <form onSubmit={handleManualUpiSubmit} className="space-y-4 text-xs">
            {upiSubmitSuccess && (
              <div className="p-4 bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 rounded-2xl flex items-start gap-2.5">
                <span className="text-base">✓</span>
                <div>
                  <p className="font-bold">Submission Received!</p>
                  <p className="mt-0.5 text-[11px]">{upiSubmitSuccess}</p>
                </div>
              </div>
            )}

            {upiSubmitError && (
              <div className="p-4 bg-rose-500/10 border border-rose-500/30 text-rose-300 rounded-2xl flex items-start gap-2.5">
                <span className="text-base">⚠️</span>
                <div>
                  <p className="font-bold">Error</p>
                  <p className="mt-0.5 text-[11px]">{upiSubmitError}</p>
                </div>
              </div>
            )}

            <div>
              <label className="text-[11px] font-bold text-slate-300 uppercase block mb-1.5">
                Select Coaching Package <span className="text-amber-400">*</span>
              </label>
              <select
                value={selectedUpiPkg}
                onChange={(e) => setSelectedUpiPkg(e.target.value as PackageId)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-white font-medium focus:outline-none focus:border-amber-500"
              >
                {COACHING_PACKAGES_LIST.map((pkg) => (
                  <option key={pkg.id} value={pkg.id}>
                    {pkg.name} — ₹{pkg.amount.toLocaleString('en-IN')} ({pkg.sessions} live sessions)
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[11px] font-bold text-slate-300 uppercase block mb-1.5">
                12-Digit UTR / Transaction Reference <span className="text-amber-400">*</span>
              </label>
              <input
                type="text"
                required
                placeholder="e.g. 423456789012"
                value={upiRefInput}
                onChange={(e) => setUpiRefInput(e.target.value.trim())}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-white font-mono text-sm placeholder-slate-500 focus:outline-none focus:border-amber-500"
              />
            </div>

            <div>
              <label className="text-[11px] font-bold text-slate-300 uppercase block mb-1.5">
                Payment Screenshot URL (Optional)
              </label>
              <input
                type="url"
                placeholder="https://..."
                value={upiProofUrl}
                onChange={(e) => setUpiProofUrl(e.target.value.trim())}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-white placeholder-slate-500 focus:outline-none focus:border-amber-500"
              />
            </div>

            <div>
              <label className="text-[11px] font-bold text-slate-300 uppercase block mb-1.5">
                Notes for Admin (Optional)
              </label>
              <textarea
                rows={2}
                placeholder="e.g., Transferred from Ramesh Nayak GPay account..."
                value={upiNotes}
                onChange={(e) => setUpiNotes(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white placeholder-slate-500 focus:outline-none focus:border-amber-500 resize-none"
              />
            </div>

            <button
              type="submit"
              disabled={submittingUpi || !upiRefInput.trim()}
              className="w-full py-3.5 px-6 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 font-black text-sm transition-all shadow-gold disabled:opacity-50"
            >
              {submittingUpi ? 'Submitting Details...' : 'Submit Payment Reference for Approval →'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
