-- TS-3: a statement's status only moves forward: draft → issued → void. Without this, setting an
-- issued row back to 'draft' would lift the 0006 triggers (snapshot changes, deletion).
CREATE TRIGGER `statements_status_forward` BEFORE UPDATE OF `status` ON `statements`
WHEN OLD.status != NEW.status
  AND NOT (OLD.status = 'draft' AND NEW.status = 'issued')
  AND NOT (OLD.status = 'issued' AND NEW.status = 'void')
BEGIN
  SELECT RAISE(ABORT, 'statement status only moves draft → issued → void');
END;
--> statement-breakpoint
-- A void statement's reason and time are part of the record too.
CREATE TRIGGER `statements_void_fixed` BEFORE UPDATE ON `statements`
WHEN OLD.status = 'void'
  AND (NEW.void_reason IS NOT OLD.void_reason OR NEW.voided_at IS NOT OLD.voided_at)
BEGIN
  SELECT RAISE(ABORT, 'a void statement is immutable');
END;
--> statement-breakpoint
-- Issuing needs a number, a snapshot and the PDF with its hash; voiding needs a reason.
CREATE TRIGGER `statements_issue_complete` BEFORE UPDATE OF `status` ON `statements`
WHEN (NEW.status = 'issued' AND OLD.status = 'draft'
      AND (NEW.number IS NULL OR NEW.snapshot_json IS NULL OR NEW.pdf_blob IS NULL OR NEW.pdf_sha256 IS NULL))
  OR (NEW.status = 'void' AND (NEW.void_reason IS NULL OR NEW.voided_at IS NULL))
BEGIN
  SELECT RAISE(ABORT, 'an issued statement needs its number, snapshot and PDF; a void one its reason');
END;
