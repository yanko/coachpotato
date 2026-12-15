CREATE TABLE `actual_bills` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`source_file_id` integer NOT NULL,
	`sensor_id` integer NOT NULL,
	`period_start` text NOT NULL,
	`period_end` text NOT NULL,
	`days` integer NOT NULL,
	`bill_date` text,
	`due_date` text,
	`kwh` real,
	`total_cad` real,
	`amount_due_cad` real,
	`equal_billing` integer NOT NULL,
	`components_json` text NOT NULL,
	`lines_json` text NOT NULL,
	`quality` integer,
	FOREIGN KEY (`source_file_id`) REFERENCES `source_files`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`sensor_id`) REFERENCES `sensors`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `actual_bills_file_period_idx` ON `actual_bills` (`source_file_id`,`sensor_id`,`period_start`);--> statement-breakpoint
CREATE INDEX `actual_bills_period_idx` ON `actual_bills` (`sensor_id`,`period_start`);--> statement-breakpoint
ALTER TABLE `raw_rows` ADD `extra_json` text;--> statement-breakpoint
ALTER TABLE `readings` ADD `cost_cad` real;--> statement-breakpoint
ALTER TABLE `readings` ADD `tou_code` integer;