CREATE TABLE `statements` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`status` text NOT NULL,
	`kind` text NOT NULL,
	`period_from` text NOT NULL,
	`period_to` text NOT NULL,
	`fixed_charge_json` text,
	`number` text,
	`issue_date` text,
	`due_date` text,
	`snapshot_json` text,
	`pdf_blob` blob,
	`pdf_sha256` text,
	`void_reason` text,
	`voided_at` text,
	`reissue_of_id` integer,
	`created_at` text NOT NULL,
	`created_by` text NOT NULL,
	`updated_at` text NOT NULL,
	`updated_by` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `statements_number_idx` ON `statements` (`number`);--> statement-breakpoint
CREATE INDEX `statements_period_idx` ON `statements` (`period_from`,`period_to`);--> statement-breakpoint
CREATE INDEX `statements_status_idx` ON `statements` (`status`);--> statement-breakpoint
-- TS-3: issued / void snapshots are immutable (number, period, snapshot, PDF) and cannot be deleted.
-- Voiding may still set status, void_reason, voided_at, updated_at, updated_by.
CREATE TRIGGER `statements_issued_no_delete` BEFORE DELETE ON `statements`
WHEN OLD.status != 'draft'
BEGIN
  SELECT RAISE(ABORT, 'issued statements cannot be deleted');
END;--> statement-breakpoint
CREATE TRIGGER `statements_issued_no_mutate` BEFORE UPDATE ON `statements`
WHEN OLD.status != 'draft'
  AND (
    NEW.number IS NOT OLD.number
    OR NEW.kind IS NOT OLD.kind
    OR NEW.period_from IS NOT OLD.period_from
    OR NEW.period_to IS NOT OLD.period_to
    OR NEW.fixed_charge_json IS NOT OLD.fixed_charge_json
    OR NEW.issue_date IS NOT OLD.issue_date
    OR NEW.due_date IS NOT OLD.due_date
    OR NEW.snapshot_json IS NOT OLD.snapshot_json
    OR NEW.pdf_blob IS NOT OLD.pdf_blob
    OR NEW.pdf_sha256 IS NOT OLD.pdf_sha256
    OR NEW.reissue_of_id IS NOT OLD.reissue_of_id
    OR NEW.created_at IS NOT OLD.created_at
    OR NEW.created_by IS NOT OLD.created_by
  )
BEGIN
  SELECT RAISE(ABORT, 'issued statement snapshot is immutable');
END;