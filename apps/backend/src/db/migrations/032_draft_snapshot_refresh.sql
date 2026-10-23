-- linkOnly writes the snapshot while the quote is still a draft. A later
-- Send may replace that payload and keep the same approval token. Sent,
-- approved, declined, expired, and failed_send snapshots stay write-once
-- (SMS-02 / SYNC-06). Direct DELETE stays rejected while the quote exists.
-- No new columns.

CREATE OR REPLACE FUNCTION reject_quote_snapshot_update()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  parent_status TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM quotes WHERE id = OLD.quote_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'quote_snapshots are write-once';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.quote_id IS DISTINCT FROM OLD.quote_id
     OR NEW.contractor_id IS DISTINCT FROM OLD.contractor_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'quote_snapshots are write-once';
  END IF;

  SELECT status INTO parent_status FROM quotes WHERE id = OLD.quote_id;
  -- Same statuses Send can still refresh: not frozen, and not mid-voice.
  IF parent_status IN ('draft_local', 'draft_queued', 'ai_failed') THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'quote_snapshots are write-once';
END;
$$;

COMMENT ON FUNCTION reject_quote_snapshot_update() IS
  'Allows a payload refresh only while the quote is still a pre-send draft. Sent, approved, declined, expired, and failed_send snapshots stay write-once. Direct DELETE is rejected until the parent quote is gone.';
