CREATE TABLE `rate_sources` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`enabled` integer NOT NULL,
	`version` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`updated_by` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `rate_template_versions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`source_id` integer NOT NULL,
	`version` integer NOT NULL,
	`template_json` text NOT NULL,
	`saved_at` text NOT NULL,
	`saved_by` text NOT NULL,
	`note` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `rate_template_versions_source_idx` ON `rate_template_versions` (`source_id`,`version`);