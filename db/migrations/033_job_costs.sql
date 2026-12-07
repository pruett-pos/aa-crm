-- Job costs from supplier receipts, and the receipt agent that reads billing@. Safe to re-run.
-- Dev databases only; review before running elsewhere.

-- One supplier document (invoice, receipt or credit memo). The unique key below is what stops the same receipt from ever
-- being counted twice, whether it came by email or was typed in by hand.
CREATE TABLE IF NOT EXISTS cost_receipts (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier           text NOT NULL CHECK (supplier IN ('pruett', 'srs', 'beacon', 'abc', 'other')),
  supplier_name      text NOT NULL CHECK (length(supplier_name) BETWEEN 1 AND 120),
  invoice_number     text NOT NULL CHECK (length(invoice_number) BETWEEN 1 AND 60),
  invoice_date       date,
  po_number          text,
  job_reference      text,
  ship_to            text,
  customer_name      text,
  subtotal_cents     bigint NOT NULL,
  tax_cents          bigint NOT NULL DEFAULT 0,
  total_cents        bigint NOT NULL,               -- negative for credits and returns
  kind_hint          text CHECK (kind_hint IN ('material', 'labor', 'disposal', 'rental', 'other')),
  source             text NOT NULL CHECK (source IN ('manual', 'email')),
  file_data          bytea,
  file_mime          text,
  file_name          text,
  email_message_id   text,
  status             text NOT NULL DEFAULT 'needs_review' CHECK (status IN ('needs_review', 'applied', 'not_a_job_cost', 'void')),
  suggested_division division,                      -- who reviews it (null: every PM)
  match_confidence   integer CHECK (match_confidence BETWEEN 0 AND 100),
  match_reason       text,
  suggestions        jsonb NOT NULL DEFAULT '[]',  -- the agent's top 3 jobs, each with why
  extraction         jsonb,                        -- what the agent read, kept as it was
  review_note        text,
  created_by         uuid REFERENCES users(id),    -- null: the receipt agent
  reviewed_by        uuid REFERENCES users(id),
  reviewed_at        timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS cost_receipts_invoice_key ON cost_receipts (supplier, lower(regexp_replace(invoice_number, '\s', '', 'g')));
CREATE INDEX IF NOT EXISTS cost_receipts_status_idx ON cost_receipts (status, created_at);

-- What is applied to a job: one row per receipt, or several when a receipt is split between jobs or trades.
CREATE TABLE IF NOT EXISTS job_costs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id     uuid NOT NULL REFERENCES cost_receipts(id) ON DELETE RESTRICT,
  job_id         uuid NOT NULL REFERENCES jobs(id) ON DELETE RESTRICT,
  division       division NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('material', 'labor', 'disposal', 'rental', 'other')),
  subtotal_cents bigint NOT NULL,
  tax_cents      bigint NOT NULL DEFAULT 0,
  total_cents    bigint NOT NULL,
  status         text NOT NULL DEFAULT 'applied' CHECK (status IN ('applied', 'void')),
  applied_by     uuid REFERENCES users(id),        -- null: applied by the receipt agent
  voided_by      uuid REFERENCES users(id),
  voided_at      timestamptz,
  void_reason    text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT job_costs_void_has_who CHECK (status <> 'void' OR (voided_by IS NOT NULL AND voided_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS job_costs_job_idx ON job_costs (job_id, status);
CREATE INDEX IF NOT EXISTS job_costs_receipt_idx ON job_costs (receipt_id);

-- Optional lines read from a receipt.
CREATE TABLE IF NOT EXISTS job_cost_lines (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id      uuid NOT NULL REFERENCES cost_receipts(id) ON DELETE CASCADE,
  sort_order      integer NOT NULL DEFAULT 0,
  sku             text,
  description     text NOT NULL,
  quantity        numeric(12,2),
  unit            text,
  unit_cost_cents bigint,
  amount_cents    bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS job_cost_lines_receipt_idx ON job_cost_lines (receipt_id);

-- One row per billing@ message the agent has looked at. A message with a row here is never processed again, even if
-- putting the Gmail label on it failed.
CREATE TABLE IF NOT EXISTS receipt_emails (
  message_id    text PRIMARY KEY,
  received_at   timestamptz,
  from_address  text,
  subject       text,
  outcome       text NOT NULL CHECK (outcome IN ('applied', 'needs_review', 'not_a_receipt', 'duplicate', 'error')),
  attempts      integer NOT NULL DEFAULT 1,
  label_applied text,
  receipt_id    uuid REFERENCES cost_receipts(id) ON DELETE SET NULL,
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Each pass of the receipt agent (cron every 15 minutes, or an admin's "Check billing inbox now").
CREATE TABLE IF NOT EXISTS receipt_agent_runs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trigger      text NOT NULL CHECK (trigger IN ('cron', 'manual')),
  triggered_by uuid REFERENCES users(id),
  status       text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'ok', 'warning', 'error')),
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  messages     integer NOT NULL DEFAULT 0,
  applied      integer NOT NULL DEFAULT 0,
  needs_review integer NOT NULL DEFAULT 0,
  not_receipts integer NOT NULL DEFAULT 0,
  duplicates   integer NOT NULL DEFAULT 0,
  errors       integer NOT NULL DEFAULT 0,
  error        text
);
CREATE INDEX IF NOT EXISTS receipt_agent_runs_started_idx ON receipt_agent_runs (started_at DESC);

-- The QuickBooks bill for an applied receipt. Waits until the QuickBooks connection exists; the bill id is kept so a
-- bill is never created twice, and voiding a cost never leaves its bill behind silently.
CREATE TABLE IF NOT EXISTS job_cost_bills (
  receipt_id   uuid PRIMARY KEY REFERENCES cost_receipts(id) ON DELETE RESTRICT,
  status       text NOT NULL DEFAULT 'waiting_for_quickbooks'
               CHECK (status IN ('waiting_for_quickbooks', 'pending', 'done', 'failed', 'void_needed', 'voided')),
  request_id   uuid NOT NULL DEFAULT gen_random_uuid(),
  qbo_bill_id  text,
  attempts     integer NOT NULL DEFAULT 0,
  last_error   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- The QuickBooks expense account for each kind of cost (Settings, Costs).
CREATE TABLE IF NOT EXISTS cost_kind_accounts (
  kind             text PRIMARY KEY CHECK (kind IN ('material', 'labor', 'disposal', 'rental', 'other')),
  qbo_account_name text NOT NULL CHECK (length(qbo_account_name) BETWEEN 1 AND 100),
  updated_by       uuid REFERENCES users(id),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
