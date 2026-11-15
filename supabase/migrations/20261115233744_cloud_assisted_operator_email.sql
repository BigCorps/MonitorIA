-- One alert per assisted request, no camera addresses or credentials.
-- Pre-existing Preview requests are deliberately not emailed retroactively.
ALTER TABLE public.cloud_assisted_requests
  ADD COLUMN equipment jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN email_status text NOT NULL DEFAULT 'pending'
    CHECK (email_status IN ('pending','sending','sent','failed','skipped')),
  ADD COLUMN email_claimed_at timestamptz,
  ADD COLUMN email_sent_at timestamptz,
  ADD COLUMN email_last_error text;
UPDATE public.cloud_assisted_requests SET email_status = 'skipped';
CREATE INDEX cloud_assisted_email_pending_idx
  ON public.cloud_assisted_requests(email_status, created_at)
  WHERE email_status IN ('pending','failed','sending');
