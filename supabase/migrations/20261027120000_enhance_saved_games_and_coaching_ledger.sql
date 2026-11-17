-- ============================================================================
-- CHESSHUB ACADEMY: PLAY CHESS, 15-BOT ENGINE, ATTENDANCE DEDUCTIONS & UPI
-- Migration: 20261027120000_enhance_saved_games_and_coaching_ledger.sql
-- Status: ADDITIVE, NON-DESTRUCTIVE MIGRATION
-- ============================================================================

-- 1. Enhance saved_games table with metadata columns
ALTER TABLE IF EXISTS public.saved_games
  ADD COLUMN IF NOT EXISTS white_player TEXT,
  ADD COLUMN IF NOT EXISTS black_player TEXT,
  ADD COLUMN IF NOT EXISTS result TEXT DEFAULT '*',
  ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'completed' CHECK (status IN ('completed', 'in_progress')),
  ADD COLUMN IF NOT EXISTS event TEXT,
  ADD COLUMN IF NOT EXISTS opening TEXT,
  ADD COLUMN IF NOT EXISTS time_control TEXT,
  ADD COLUMN IF NOT EXISTS fen TEXT;

CREATE INDEX IF NOT EXISTS idx_saved_games_status ON public.saved_games(status);
CREATE INDEX IF NOT EXISTS idx_saved_games_result ON public.saved_games(result);

-- 2. Student Session Deductions Ledger (Append-only audit trail)
CREATE TABLE IF NOT EXISTS public.student_session_deductions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entitlement_id UUID REFERENCES public.student_session_entitlements(id) ON DELETE RESTRICT,
  student_id UUID NOT NULL REFERENCES public.student_profiles(id) ON DELETE RESTRICT,
  class_id UUID REFERENCES public.classes(id) ON DELETE SET NULL,
  coach_id UUID REFERENCES public.coach_profiles(id) ON DELETE SET NULL,
  deduction_reason TEXT NOT NULL DEFAULT 'CLASS_ATTENDANCE',
  confirmed_by_coach BOOLEAN NOT NULL DEFAULT true,
  deducted_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  notes TEXT,
  CONSTRAINT unique_class_student_deduction UNIQUE (class_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_session_deductions_student ON public.student_session_deductions(student_id);
CREATE INDEX IF NOT EXISTS idx_session_deductions_class ON public.student_session_deductions(class_id);

ALTER TABLE public.student_session_deductions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Students read own deductions" ON public.student_session_deductions;
CREATE POLICY "Students read own deductions" ON public.student_session_deductions
  FOR SELECT TO authenticated
  USING (
    student_id IN (SELECT id FROM public.student_profiles WHERE user_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND UPPER(role) = 'ADMIN')
  );

DROP POLICY IF EXISTS "Coaches read deductions for their classes" ON public.student_session_deductions;
CREATE POLICY "Coaches read deductions for their classes" ON public.student_session_deductions
  FOR SELECT TO authenticated
  USING (
    coach_id IN (SELECT id FROM public.coach_profiles WHERE user_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND UPPER(role) = 'ADMIN')
  );

-- 3. Manual UPI Payments Table
CREATE TABLE IF NOT EXISTS public.manual_upi_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.student_profiles(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  package_id TEXT NOT NULL,
  package_name TEXT NOT NULL,
  session_count INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  upi_reference TEXT NOT NULL UNIQUE,
  proof_url TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  admin_notes TEXT,
  approved_by UUID REFERENCES public.users(id),
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_manual_upi_student ON public.manual_upi_payments(student_id);
CREATE INDEX IF NOT EXISTS idx_manual_upi_status ON public.manual_upi_payments(status);

ALTER TABLE public.manual_upi_payments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Students view own UPI submissions" ON public.manual_upi_payments;
CREATE POLICY "Students view own UPI submissions" ON public.manual_upi_payments
  FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND UPPER(role) = 'ADMIN')
  );

DROP POLICY IF EXISTS "Students submit manual UPI" ON public.manual_upi_payments;
CREATE POLICY "Students submit manual UPI" ON public.manual_upi_payments
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
  );

-- 4. Student Lichess Connections Table
CREATE TABLE IF NOT EXISTS public.student_lichess_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL UNIQUE REFERENCES public.student_profiles(id) ON DELETE CASCADE,
  lichess_username TEXT NOT NULL,
  access_token TEXT, -- Server-side encrypted or protected token
  token_scope TEXT,
  connected_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  last_sync_at TIMESTAMPTZ,
  ratings JSONB DEFAULT '{}'::jsonb,
  stats JSONB DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_lichess_connections_student ON public.student_lichess_connections(student_id);

ALTER TABLE public.student_lichess_connections ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Students manage own lichess connection" ON public.student_lichess_connections;
CREATE POLICY "Students manage own lichess connection" ON public.student_lichess_connections
  FOR ALL TO authenticated
  USING (
    student_id IN (SELECT id FROM public.student_profiles WHERE user_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND UPPER(role) = 'ADMIN')
  )
  WITH CHECK (
    student_id IN (SELECT id FROM public.student_profiles WHERE user_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND UPPER(role) = 'ADMIN')
  );

-- 5. Student Bot Daily Points Tracking (to enforce configurable daily limit per bot level)
CREATE TABLE IF NOT EXISTS public.student_bot_daily_points (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL,
  bot_level INTEGER NOT NULL,
  date DATE NOT NULL DEFAULT CURRENT_DATE,
  points_earned INTEGER NOT NULL DEFAULT 0,
  wins_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT unique_student_bot_date UNIQUE (student_id, bot_level, date)
);

CREATE INDEX IF NOT EXISTS idx_bot_daily_points_lookup ON public.student_bot_daily_points(student_id, bot_level, date);
