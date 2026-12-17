CREATE TABLE `automation_test_aliases` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`automation_test_id` integer NOT NULL,
	`kind` text NOT NULL,
	`value` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`automation_test_id`) REFERENCES `automation_tests`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `aliases_kind_value_idx` ON `automation_test_aliases` (`kind`,`value`);--> statement-breakpoint
CREATE INDEX `aliases_test_idx` ON `automation_test_aliases` (`automation_test_id`);--> statement-breakpoint
CREATE TABLE `automation_tests` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`automation_id` text,
	`test_case_id` integer,
	`title` text NOT NULL,
	`file` text,
	`playwright_test_id` text,
	`merged_into` integer,
	`merged_by` text,
	`merged_at` text,
	`merge_reason` text,
	`first_seen_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`last_seen_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `automation_tests_case_idx` ON `automation_tests` (`test_case_id`);--> statement-breakpoint
CREATE TABLE `result_exclusions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`execution_result_id` integer NOT NULL,
	`reason` text NOT NULL,
	`excluded_by` text NOT NULL,
	`excluded_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`revoked_by` text,
	`revoked_at` text,
	`revoke_reason` text,
	FOREIGN KEY (`execution_result_id`) REFERENCES `execution_results`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `exclusions_result_idx` ON `result_exclusions` (`execution_result_id`);--> statement-breakpoint
CREATE TABLE `test_latest_results` (
	`automation_test_id` integer PRIMARY KEY NOT NULL,
	`test_case_id` integer,
	`latest_result_id` integer,
	`latest_execution_id` integer,
	`latest_outcome` text,
	`latest_at` text,
	`last_valid_result_id` integer,
	`last_valid_execution_id` integer,
	`last_valid_outcome` text,
	`last_valid_at` text,
	`executions` integer DEFAULT 0 NOT NULL,
	`failures` integer DEFAULT 0 NOT NULL,
	`excluded` integer DEFAULT 0 NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
ALTER TABLE `execution_requests` ADD `name` text;--> statement-breakpoint
ALTER TABLE `execution_requests` ADD `execution_type` text DEFAULT 'Automated' NOT NULL;--> statement-breakpoint
ALTER TABLE `execution_requests` ADD `source` text DEFAULT 'platform' NOT NULL;--> statement-breakpoint
ALTER TABLE `execution_requests` ADD `external_ref` text;--> statement-breakpoint
ALTER TABLE `execution_requests` ADD `ado_plan_id` integer;--> statement-breakpoint
ALTER TABLE `execution_requests` ADD `ado_suite_id` integer;--> statement-breakpoint
ALTER TABLE `execution_requests` ADD `executed_by` text;--> statement-breakpoint
ALTER TABLE `execution_results` ADD `timed_out` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `execution_results` ADD `automation_test_id` integer;--> statement-breakpoint
CREATE INDEX `results_test_idx` ON `execution_results` (`automation_test_id`);--> statement-breakpoint
-- Backfill (fills the new column only; recorded statuses are unchanged): a failed result whose final Playwright
-- attempt ended in 'timedOut', or whose error is Playwright's test time-out, is reported as Timed Out.
UPDATE `execution_results` SET `timed_out` = 1
WHERE `status` = 'Failed' AND (
  (SELECT a.`raw_status` FROM `execution_attempts` a WHERE a.`execution_result_id` = `execution_results`.`id` ORDER BY a.`attempt_no` DESC LIMIT 1) = 'timedOut'
  OR `error_message` LIKE 'Test timeout of %ms exceeded%'
);
