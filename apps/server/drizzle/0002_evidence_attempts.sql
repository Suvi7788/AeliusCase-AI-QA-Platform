CREATE TABLE `execution_attempts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`execution_result_id` integer NOT NULL,
	`attempt_no` integer NOT NULL,
	`status` text NOT NULL,
	`raw_status` text,
	`started_at` text,
	`duration_ms` integer DEFAULT 0 NOT NULL,
	`error_message` text,
	`error_stack` text,
	`error_location` text,
	`stdout` text,
	`stderr` text,
	`timeline` text,
	`console` text,
	`network` text,
	`page_errors` text,
	`storage_dir` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`execution_result_id`) REFERENCES `execution_results`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `attempts_result_idx` ON `execution_attempts` (`execution_result_id`);--> statement-breakpoint
ALTER TABLE `attachments` ADD `attempt_id` integer;--> statement-breakpoint
ALTER TABLE `attachments` ADD `sha256` text;--> statement-breakpoint
ALTER TABLE `attachments` ADD `deleted_at` text;--> statement-breakpoint
ALTER TABLE `execution_results` ADD `flaky` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `execution_results` ADD `started_at` text;--> statement-breakpoint
ALTER TABLE `execution_results` ADD `finished_at` text;--> statement-breakpoint
ALTER TABLE `execution_results` ADD `storage_dir` text;--> statement-breakpoint
ALTER TABLE `failure_analyses` ADD `details` text;--> statement-breakpoint
UPDATE `attachments` SET `rel_path` = 'evidence/' || `rel_path` WHERE `rel_path` NOT LIKE 'evidence/%' AND `rel_path` NOT LIKE 'executions/%';
