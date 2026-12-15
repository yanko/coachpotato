CREATE TABLE `audit_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ts` text NOT NULL,
	`actor_type` text NOT NULL,
	`actor_id` integer,
	`actor_name` text,
	`actor_role` text,
	`ip` text,
	`action` text NOT NULL,
	`entity_type` text,
	`entity_id` text,
	`before_json` text,
	`after_json` text,
	`request_id` text,
	`status_code` integer,
	`prev_hash` text NOT NULL,
	`hash` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `audit_log_hash_unique` ON `audit_log` (`hash`);--> statement-breakpoint
CREATE TABLE `import_conflicts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`sensor_id` integer NOT NULL,
	`granularity` text NOT NULL,
	`period_key` text NOT NULL,
	`kept_kwh` real NOT NULL,
	`kept_source_file_id` integer NOT NULL,
	`other_kwh` real NOT NULL,
	`other_source_file_id` integer NOT NULL,
	`reason` text NOT NULL,
	FOREIGN KEY (`sensor_id`) REFERENCES `sensors`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`kept_source_file_id`) REFERENCES `source_files`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`other_source_file_id`) REFERENCES `source_files`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `import_conflicts_sensor_idx` ON `import_conflicts` (`sensor_id`,`granularity`,`period_key`);--> statement-breakpoint
CREATE TABLE `quality_issues` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`sensor_id` integer NOT NULL,
	`kind` text NOT NULL,
	`start` text NOT NULL,
	`end` text NOT NULL,
	`hours` integer NOT NULL,
	`kwh_affected` real NOT NULL,
	`excluded` integer NOT NULL,
	`detail` text,
	FOREIGN KEY (`sensor_id`) REFERENCES `sensors`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `quality_issues_sensor_idx` ON `quality_issues` (`sensor_id`);--> statement-breakpoint
CREATE TABLE `raw_rows` (
	`source_file_id` integer NOT NULL,
	`line_no` integer NOT NULL,
	`sensor_id` integer NOT NULL,
	`granularity` text NOT NULL,
	`period_key` text NOT NULL,
	`kwh` real NOT NULL,
	PRIMARY KEY(`source_file_id`, `line_no`, `sensor_id`),
	FOREIGN KEY (`source_file_id`) REFERENCES `source_files`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`sensor_id`) REFERENCES `sensors`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `raw_rows_lookup_idx` ON `raw_rows` (`source_file_id`,`sensor_id`,`granularity`,`period_key`);--> statement-breakpoint
CREATE TABLE `readings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`sensor_id` integer NOT NULL,
	`granularity` text NOT NULL,
	`period_key` text NOT NULL,
	`period_start_utc` text NOT NULL,
	`kwh` real NOT NULL,
	`source` text NOT NULL,
	`source_file_id` integer NOT NULL,
	`quality` text,
	`included` integer,
	`note` text,
	FOREIGN KEY (`sensor_id`) REFERENCES `sensors`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_file_id`) REFERENCES `source_files`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `readings_key_idx` ON `readings` (`sensor_id`,`granularity`,`period_key`);--> statement-breakpoint
CREATE TABLE `sensors` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`external_id` text NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`settings_json` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sensors_external_id_unique` ON `sensors` (`external_id`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`id_hash` text PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`csrf_token` text NOT NULL,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`last_seen_at` text NOT NULL,
	`ip` text,
	`user_agent` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `sessions_user_idx` ON `sessions` (`user_id`);--> statement-breakpoint
CREATE TABLE `source_files` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`sha256` text NOT NULL,
	`filename` text NOT NULL,
	`kind` text NOT NULL,
	`granularity` text NOT NULL,
	`sensor_ids_json` text NOT NULL,
	`range_start` text NOT NULL,
	`range_end` text NOT NULL,
	`row_count` integer NOT NULL,
	`stats_json` text NOT NULL,
	`archive_path` text NOT NULL,
	`import_order` integer NOT NULL,
	`imported_at` text NOT NULL,
	`imported_by` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `source_files_sha256_unique` ON `source_files` (`sha256`);--> statement-breakpoint
CREATE UNIQUE INDEX `source_files_import_order_unique` ON `source_files` (`import_order`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`username` text NOT NULL,
	`password_hash` text NOT NULL,
	`role` text NOT NULL,
	`created_at` text NOT NULL,
	`disabled_at` text,
	`failed_logins` integer DEFAULT 0 NOT NULL,
	`locked_until` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_username_unique` ON `users` (`username`);