'use client';

import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import type { PackageId } from '@/constants/PRICING';
import { getPackageById } from '@/constants/PRICING';

interface PublicCheckoutModalProps {
  isOpen: boolean;
  onClose: () => void;
  packageId: PackageId;
  currency?: 'INR' | 'USD';
  initialCoupon?: string;
}

interface CouponValidationState {
  code: string;
  valid: boolean;
  discountAmount: number;
  finalAmount: number;
  description?: string;
  error?: string;
}

export default function PublicCheckoutModal({
  isOpen,
  onClose,
  packageId,
  currency = 'INR',
  initialCoupon = '',
}: PublicCheckoutModalProps) {
  const pkg = getPackageById(packageId);

  // Client-side mount flag for createPortal
  const [isMounted, setIsMounted] = useState(false);
  useEffect(() => {
    setIsMounted(true);
  }, []);

  // Form Fields
  const [payerName, setPayerName] = useState('');
  const [studentName, setStudentName] = useState('');
  const [parentName, setParentName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [policyAccepted, setPolicyAccepted] = useState(true);

  // Coupon state
  const [couponCodeInput, setCouponCodeInput] = useState(initialCoupon);
  const [validatingCoupon, setValidatingCoupon] = useState(false);
  const [appliedCoupon, setAppliedCoupon] = useState<CouponValidationState | null>(null);

  // Auth / Checkout state
  const [authenticatedUser, setAuthenticatedUser] = useState<any>(null);
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Lock body scroll while modal is active
  useEffect(() => {
    if (!isOpen) return;
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = originalOverflow;
    };
  }, [isOpen]);

  // Keyboard navigation: Escape key closes modal
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, submitting, onClose]);

  // Check server-side auth state silently via /api/auth/me (never redirect, never loop)
  useEffect(() => {
    let mounted = true;
    async function checkAuth() {
      try {
        const res = await fetch('/api/auth/me');
        if (res.ok) {
          const data = await res.json();
          if (mounted && data.authenticated && data.user) {
            setAuthenticatedUser(data.user);
            const fullName = `${data.user.firstName || ''} ${data.user.lastName || ''}`.trim();
            if (fullName) {
              setStudentName((prev) => prev || fullName);
              setPayerName((prev) => prev || fullName);
            }
            if (data.user.email) {
              setEmail((prev) => prev || data.user.email);
            }
          }
        }
      } catch (err) {
        // Guest mode fallback
      } finally {
        if (mounted) setLoadingAuth(false);
      }
    }
    checkAuth();
    return () => {
      mounted = false;
    };
  }, []);

  // Validate coupon with server
  const handleApplyCoupon = async (codeToValidate?: string) => {
    const code = (codeToValidate || couponCodeInput).trim().toUpperCase();
    if (!code) {
      setAppliedCoupon(null);
      return;
    }

    setValidatingCoupon(true);
    setErrorMessage(null);

    try {
      const res = await fetch('/api/payment/coupon/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          couponCode: code,
          packageId,
          currency,
        }),
      });

      const data = await res.json();

      if (!res.ok || !data.valid) {
        setAppliedCoupon({
          code,
          valid: false,
          discountAmount: 0,
          finalAmount: pkg?.amount || 0,
          error: data.error || 'Invalid or ineligible coupon code',
        });
      } else {
        setAppliedCoupon({
          code: data.coupon?.code || code,
          valid: true,
          discountAmount: data.discountAmount,
          finalAmount: data.finalAmount,
          description: data.coupon?.description,
        });
      }
    } catch (e: any) {
      setAppliedCoupon({
        code,
        valid: false,
        discountAmount: 0,
        finalAmount: pkg?.amount || 0,
        error: 'Unable to validate coupon code at this time',
      });
    } finally {
      setValidatingCoupon(false);
    }
  };

  const handleRemoveCoupon = () => {
    setAppliedCoupon(null);
    setCouponCodeInput('');
  };

  // Submit checkout to create Cashfree order
  const handleInitiatePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!pkg) {
      setErrorMessage('Selected coaching package is invalid.');
      return;
    }

    if (!policyAccepted) {
      setErrorMessage('Please acknowledge the terms and coaching rescheduling policy.');
      return;
    }

    const cleanDigits = phone.replace(/\D/g, '');
    if (!authenticatedUser && cleanDigits.length < 10) {
      setErrorMessage('Please enter a valid 10-digit WhatsApp/mobile number for schedule updates.');
      return;
    }

    if (!email || !email.includes('@')) {
      setErrorMessage('Please enter a valid email address for receipt delivery.');
      return;
    }

    if (!studentName.trim()) {
      setErrorMessage("Please enter the student's full name.");
      return;
    }

    try {
      setSubmitting(true);

      const payload = {
        packageId,
        payerName: payerName.trim() || studentName.trim(),
        studentName: studentName.trim(),
        parentName: parentName.trim() || payerName.trim(),
        phone: cleanDigits.length >= 10 ? cleanDigits.slice(-10) : '9876543210',
        email: email.trim().toLowerCase(),
        notes: notes.trim(),
        couponCode: appliedCoupon?.valid ? appliedCoupon.code : undefined,
        policyAccepted: true,
      };

      const res = await fetch('/api/payment/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await res.json();

      if (!res.ok || !data.success) {
        setErrorMessage(data.error || 'Failed to create payment order. Please try again.');
        setSubmitting(false);
        return;
      }

      // Redirect immediately to Cashfree Hosted Checkout
      if (data.hostedCheckoutUrl) {
        window.location.href = data.hostedCheckoutUrl;
        return;
      }

      // Fallback redirection to status page
      window.location.href = `/payment/status?order_id=${data.orderId}`;
    } catch (err: any) {
      console.error('[PublicCheckoutModal] Order error:', err);
      setErrorMessage(err?.message || 'Network error initiating Cashfree payment.');
      setSubmitting(false);
    }
  };

  if (!isOpen || !pkg || !isMounted) return null;

  const originalPrice = pkg.amount;
  const currentFinalPrice = appliedCoupon?.valid ? appliedCoupon.finalAmount : originalPrice;
  const currentDiscount = appliedCoupon?.valid ? appliedCoupon.discountAmount : 0;
  const perSessionPrice = Math.round(currentFinalPrice / pkg.sessions);

  return createPortal(
    <div
      className="fixed inset-0 z-[100] overflow-y-auto bg-slate-950/90 backdrop-blur-xl p-3 sm:p-6 animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-labelledby="checkout-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) {
          onClose();
        }
      }}
    >
      <div className="min-h-full flex items-start justify-center py-4 sm:py-8">
        <div className="relative w-full max-w-2xl bg-gradient-to-b from-slate-900 via-slate-900 to-slate-950 border border-slate-700/70 rounded-3xl shadow-[0_25px_60px_-15px_rgba(0,0,0,0.8),0_0_40px_rgba(245,158,11,0.12)] overflow-hidden text-white ring-1 ring-white/10">
        
        {/* Ambient Top Glow */}
        <div className="pointer-events-none absolute -top-20 -right-20 w-56 h-56 bg-amber-500/10 rounded-full blur-3xl" />
        <div className="pointer-events-none absolute -top-20 -left-20 w-56 h-56 bg-blue-500/10 rounded-full blur-3xl" />

        {/* Top Header Banner */}
        <div className="relative bg-gradient-to-r from-slate-900 via-slate-800/80 to-slate-900 border-b border-slate-800 px-6 py-5 flex items-center justify-between">
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-amber-400/20 via-amber-500/10 to-amber-600/30 border border-amber-500/40 flex items-center justify-center text-2xl shadow-inner shadow-amber-500/20 flex-shrink-0">
              ♟️
            </div>
            <div>
              <div className="flex items-center gap-2 mb-0.5">
                <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-400 border border-amber-500/30">
                  Official Academy Enrollment
                </span>
                <span className="hidden sm:inline-flex text-[10px] font-semibold text-slate-400">
                  • 100% Verified
                </span>
              </div>
              <h2 id="checkout-modal-title" className="text-lg sm:text-xl font-extrabold text-white tracking-tight">
                Complete Your Coaching Enrollment
              </h2>
              <p className="text-xs text-amber-300/90 font-medium flex items-center gap-1.5 mt-0.5">
                <span>{pkg.name}</span>
                <span>•</span>
                <span>{pkg.sessions} Live 1-on-1 Sessions</span>
                <span className="text-slate-400 text-[11px]">(₹{perSessionPrice}/session)</span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="w-9 h-9 rounded-full bg-slate-800/80 hover:bg-slate-700/80 border border-slate-700/60 flex items-center justify-center text-slate-400 hover:text-white transition-all shadow-sm focus:outline-none focus:ring-2 focus:ring-amber-500/50 flex-shrink-0"
            aria-label="Close checkout"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Authenticated / Student Status Bar */}
        <div className="px-6 py-3 bg-slate-950/60 border-b border-slate-800/80 text-xs flex flex-wrap items-center justify-between gap-2">
          {authenticatedUser ? (
            <div className="flex items-center gap-2 text-emerald-400 font-medium">
              <span className="w-5 h-5 rounded-full bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-xs">
                ✓
              </span>
              <span>
                Signed in as <strong className="text-white">{authenticatedUser.email}</strong>
              </span>
              <span className="hidden sm:inline text-slate-400 text-[11px]">• Sessions will be credited automatically</span>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-slate-300">
              <span className="w-5 h-5 rounded-full bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-400 text-xs">
                ⚡
              </span>
              <span>
                <strong className="text-amber-400">Guest Checkout:</strong> Enter details below. Your portal account will be linked automatically.
              </span>
            </div>
          )}
          <span className="text-[11px] text-slate-400 font-medium bg-slate-800/50 px-2 py-0.5 rounded-md border border-slate-700/40">
            Cashfree Verified Gateway
          </span>
        </div>

        <form onSubmit={handleInitiatePayment} className="p-5 sm:p-6 space-y-6">
          {errorMessage && (
            <div className="p-4 rounded-2xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs font-semibold flex items-start gap-3 animate-in shake duration-200">
              <span className="text-base flex-shrink-0">⚠️</span>
              <div>
                <p className="font-bold text-red-200">Payment Notice</p>
                <p className="mt-0.5">{errorMessage}</p>
              </div>
            </div>
          )}

          {/* Student & Contact Information */}
          <div className="space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800/80 pb-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-amber-400" />
                Student & Contact Information
              </h3>
              <span className="text-[11px] text-slate-500">* Required for coaching coordination</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center gap-1.5">
                  <svg className="w-3.5 h-3.5 text-amber-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                  </svg>
                  Student&apos;s Full Name <span className="text-amber-400">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Aarav Sharma"
                  value={studentName}
                  onChange={(e) => setStudentName(e.target.value)}
                  disabled={submitting}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950/80 border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-500/20 transition-all shadow-inner"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center gap-1.5">
                  <svg className="w-3.5 h-3.5 text-slate-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
                  </svg>
                  Parent / Guardian Name
                </label>
                <input
                  type="text"
                  placeholder="e.g. Ramesh Sharma"
                  value={parentName}
                  onChange={(e) => setParentName(e.target.value)}
                  disabled={submitting}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950/80 border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-500/20 transition-all shadow-inner"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center gap-1.5">
                  <svg className="w-3.5 h-3.5 text-amber-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                  </svg>
                  Email Address (for receipt) <span className="text-amber-400">*</span>
                </label>
                <input
                  type="email"
                  required
                  placeholder="parent@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={submitting}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950/80 border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-500/20 transition-all shadow-inner"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center gap-1.5">
                  <svg className="w-3.5 h-3.5 text-emerald-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z" />
                  </svg>
                  WhatsApp / Phone Number <span className="text-amber-400">*</span>
                </label>
                <div className="relative flex rounded-xl overflow-hidden bg-slate-950/80 border border-slate-800 focus-within:border-amber-500 focus-within:ring-2 focus-within:ring-amber-500/20 transition-all shadow-inner">
                  <div className="flex items-center gap-1.5 px-3 bg-slate-900 border-r border-slate-800 text-xs font-bold text-slate-300 select-none">
                    <span>🇮🇳</span>
                    <span>+91</span>
                  </div>
                  <input
                    type="tel"
                    required
                    placeholder="98765 43210"
                    maxLength={10}
                    value={phone}
                    onChange={(e) => setPhone(e.target.value.replace(/\D/g, ''))}
                    disabled={submitting}
                    className="w-full px-3.5 py-2.5 bg-transparent text-sm text-white placeholder-slate-500 focus:outline-none font-mono tracking-wider"
                  />
                </div>
                <p className="text-[10px] text-slate-400 mt-1">
                  Class join links & calendar reminders are sent to WhatsApp.
                </p>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center gap-1.5">
                <svg className="w-3.5 h-3.5 text-slate-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                </svg>
                Special Requests or Notes (Optional)
              </label>
              <textarea
                rows={2}
                placeholder="Preferred batch timings (weekdays / weekends), child's current chess level, tournament goals..."
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                disabled={submitting}
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950/80 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-500/20 transition-all shadow-inner resize-none"
              />
            </div>
          </div>

          {/* Coupon Code Section */}
          <div className="p-4 sm:p-5 rounded-2xl bg-gradient-to-r from-slate-950/90 via-slate-900/90 to-slate-950/90 border border-slate-800 space-y-3 shadow-lg">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
                <span className="text-base">🎟️</span> Have an Academy Promo Code?
              </span>
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-slate-400 hidden sm:inline">Try:</span>
                <button
                  type="button"
                  onClick={() => {
                    setCouponCodeInput('LEGACY6600');
                    handleApplyCoupon('LEGACY6600');
                  }}
                  disabled={validatingCoupon || submitting || !!appliedCoupon?.valid}
                  className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-md bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-amber-300 transition-colors"
                >
                  LEGACY6600
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCouponCodeInput('CHESS10');
                    handleApplyCoupon('CHESS10');
                  }}
                  disabled={validatingCoupon || submitting || !!appliedCoupon?.valid}
                  className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-md bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-amber-300 transition-colors"
                >
                  CHESS10
                </button>
              </div>
            </div>

            <div className="flex gap-2">
              <div className="relative flex-1">
                <input
                  type="text"
                  placeholder="ENTER PROMO OR LEGACY CODE"
                  value={couponCodeInput}
                  onChange={(e) => setCouponCodeInput(e.target.value.toUpperCase())}
                  disabled={validatingCoupon || submitting || !!appliedCoupon?.valid}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-700/80 text-xs font-mono font-bold text-white uppercase placeholder-slate-500 focus:outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-500/20 disabled:opacity-60 transition-all shadow-inner"
                />
              </div>

              {appliedCoupon?.valid ? (
                <button
                  type="button"
                  onClick={handleRemoveCoupon}
                  disabled={submitting}
                  className="px-4 py-2.5 rounded-xl bg-red-500/20 hover:bg-red-500/30 border border-red-500/40 text-red-300 text-xs font-bold transition-all shadow-sm"
                >
                  Remove
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => handleApplyCoupon()}
                  disabled={validatingCoupon || submitting || !couponCodeInput.trim()}
                  className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 text-xs font-extrabold transition-all shadow-md shadow-amber-500/20 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5"
                >
                  {validatingCoupon ? (
                    <>
                      <span className="w-3.5 h-3.5 border-2 border-slate-950 border-t-transparent rounded-full animate-spin" />
                      <span>Verifying...</span>
                    </>
                  ) : (
                    <span>Apply Code</span>
                  )}
                </button>
              )}
            </div>

            {appliedCoupon?.valid && (
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-300 font-semibold flex items-center justify-between animate-in fade-in">
                <div className="flex items-center gap-2">
                  <span className="w-4 h-4 rounded-full bg-emerald-500/20 flex items-center justify-center text-emerald-400 text-[10px]">
                    ✓
                  </span>
                  <span>
                    Coupon <strong>{appliedCoupon.code}</strong> applied! You save ₹{appliedCoupon.discountAmount.toLocaleString('en-IN')}.
                  </span>
                </div>
                {appliedCoupon.description && (
                  <span className="text-[11px] text-emerald-400/80 italic font-normal">
                    ({appliedCoupon.description})
                  </span>
                )}
              </div>
            )}

            {appliedCoupon && !appliedCoupon.valid && appliedCoupon.error && (
              <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-300 font-medium flex items-center gap-2">
                <span>✕</span>
                <span>{appliedCoupon.error}</span>
              </div>
            )}
          </div>

          {/* Pricing & Order Summary Card */}
          <div className="p-5 rounded-2xl bg-gradient-to-br from-amber-500/[0.06] via-slate-950/80 to-slate-900 border border-amber-500/25 space-y-3 shadow-xl relative overflow-hidden">
            <div className="flex items-center justify-between pb-2 border-b border-slate-800">
              <span className="text-[11px] font-black uppercase tracking-wider text-amber-400 flex items-center gap-1.5">
                <span>📋</span> Investment Breakdown
              </span>
              <span className="text-[11px] font-medium text-slate-400">
                Guaranteed Cashfree Price
              </span>
            </div>

            <div className="space-y-2 text-xs">
              <div className="flex justify-between text-slate-300">
                <span className="flex items-center gap-1.5">
                  <span className="text-amber-400 font-bold">•</span>
                  <span>Package Selected:</span>
                </span>
                <span className="font-semibold text-white">
                  {pkg.name} ({pkg.sessions} 1-on-1 Sessions)
                </span>
              </div>

              <div className="flex justify-between text-slate-300">
                <span className="flex items-center gap-1.5">
                  <span className="text-amber-400 font-bold">•</span>
                  <span>Standard Package Price:</span>
                </span>
                <span className="font-mono text-slate-200">
                  ₹{originalPrice.toLocaleString('en-IN')}
                </span>
              </div>

              {currentDiscount > 0 && (
                <div className="flex justify-between text-emerald-400 font-bold">
                  <span className="flex items-center gap-1.5">
                    <span>✨</span>
                    <span>Discount ({appliedCoupon?.code}):</span>
                  </span>
                  <span className="font-mono">
                    -₹{currentDiscount.toLocaleString('en-IN')}
                  </span>
                </div>
              )}

              <div className="flex justify-between text-slate-400 text-[11px]">
                <span className="flex items-center gap-1.5">
                  <span className="text-slate-500 font-bold">•</span>
                  <span>GST & Gateway Processing:</span>
                </span>
                <span className="text-emerald-400 font-semibold">₹0 (Included / Free)</span>
              </div>
            </div>

            <div className="pt-3 border-t border-dashed border-slate-700/80 flex justify-between items-baseline">
              <div>
                <span className="text-sm font-black text-white block">Final Amount Payable:</span>
                <span className="text-[11px] text-slate-400">
                  Zero hidden fees • All-inclusive
                </span>
              </div>

              <div className="text-right">
                <div className="flex items-baseline justify-end gap-1">
                  <span className="text-3xl font-black bg-gradient-to-r from-amber-300 via-yellow-200 to-amber-400 bg-clip-text text-transparent">
                    ₹{currentFinalPrice.toLocaleString('en-IN')}
                  </span>
                  <span className="text-xs text-slate-400 font-medium">INR</span>
                </div>
                <span className="text-[11px] font-semibold text-amber-400">
                  ≈ ₹{perSessionPrice} per session
                </span>
              </div>
            </div>
          </div>

          {/* Policy Acceptance Checkbox */}
          <label className="flex items-start gap-3 p-3.5 rounded-xl bg-slate-950/60 border border-slate-800/80 cursor-pointer select-none transition-colors hover:bg-slate-950">
            <input
              type="checkbox"
              required
              checked={policyAccepted}
              onChange={(e) => setPolicyAccepted(e.target.checked)}
              className="mt-0.5 w-4 h-4 rounded border-slate-700 bg-slate-900 text-amber-500 focus:ring-amber-500 focus:ring-offset-slate-950 cursor-pointer"
            />
            <span className="text-xs text-slate-300 leading-relaxed">
              I accept the{' '}
              <a href="/terms" target="_blank" className="text-amber-400 hover:text-amber-300 underline font-medium">
                Terms of Service
              </a>{' '}
              and acknowledge that 1-on-1 coaching sessions are scheduled directly with assigned coaches and carry full rescheduling flexibility.
            </span>
          </label>

          {/* Submit Action & Guarantee */}
          <div className="space-y-3.5 pt-1">
            <button
              type="submit"
              disabled={submitting}
              className="w-full py-4 px-6 rounded-2xl bg-gradient-to-r from-amber-500 via-amber-400 to-amber-500 hover:brightness-110 active:scale-[0.99] text-slate-950 font-black text-base sm:text-lg transition-all duration-200 shadow-[0_4px_25px_rgba(245,158,11,0.35)] disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 group"
            >
              {submitting ? (
                <>
                  <span className="w-5 h-5 border-2 border-slate-950 border-t-transparent rounded-full animate-spin" />
                  <span>Connecting to Cashfree Secure Gateway...</span>
                </>
              ) : (
                <>
                  <span>Proceed to Pay ₹{currentFinalPrice.toLocaleString('en-IN')}</span>
                  <span className="text-xl transition-transform duration-200 group-hover:translate-x-1">→</span>
                </>
              )}
            </button>

            {/* Trust Badges Footer */}
            <div className="pt-2 border-t border-slate-800/60 flex flex-wrap items-center justify-center gap-y-2 gap-x-4 text-[11px] text-slate-400 text-center">
              <span className="flex items-center gap-1.5">
                <svg className="w-3.5 h-3.5 text-emerald-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                </svg>
                <span>256-Bit Bank-Grade Encryption</span>
              </span>
              <span>•</span>
              <span className="flex items-center gap-1.5">
                <svg className="w-3.5 h-3.5 text-amber-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
                </svg>
                <span>Instant Wallet Credit</span>
              </span>
              <span>•</span>
              <span>UPI, GPay, PhonePe, Cards, NetBanking</span>
            </div>
          </div>
        </form>
      </div>
    </div>
  </div>,
  document.body
);
}
