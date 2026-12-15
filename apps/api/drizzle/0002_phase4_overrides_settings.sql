CREATE TABLE `reading_overrides` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`sensor_id` integer NOT NULL,
	`range_start` text NOT NULL,
	`range_end` text NOT NULL,
	`op` text NOT NULL,
	`value` real,
	`reason` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`reverted_at` text,
	`reverted_by` text,
	FOREIGN KEY (`sensor_id`) REFERENCES `sensors`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `reading_overrides_sensor_idx` ON `reading_overrides` (`sensor_id`);--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value_json` text NOT NULL,
	`updated_at` text NOT NULL,
	`updated_by` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `tariff_prices` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`plan` text NOT NULL,
	`effective_from` text NOT NULL,
	`effective_to` text,
	`prices_json` text NOT NULL,
	`verified` integer NOT NULL,
	`source` text NOT NULL,
	`updated_at` text NOT NULL,
	`updated_by` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `tariff_prices_plan_idx` ON `tariff_prices` (`plan`,`effective_from`);