CREATE TABLE `ai_activity_logs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`agent` text NOT NULL,
	`provider` text NOT NULL,
	`model` text,
	`is_mock` integer DEFAULT false NOT NULL,
	`story_id` integer,
	`status` text NOT NULL,
	`input_summary` text,
	`output_summary` text,
	`error` text,
	`duration_ms` integer,
	`input_tokens` integer,
	`output_tokens` integer,
	`actor` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ai_logs_story_idx` ON `ai_activity_logs` (`story_id`);--> statement-breakpoint
CREATE TABLE `attachments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`execution_result_id` integer NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`rel_path` text NOT NULL,
	`content_type` text,
	`size` integer DEFAULT 0 NOT NULL,
	`ado_attachment_url` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`execution_result_id`) REFERENCES `execution_results`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `attachments_result_idx` ON `attachments` (`execution_result_id`);--> statement-breakpoint
CREATE TABLE `audit_logs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`actor` text NOT NULL,
	`action` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text,
	`details` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `audit_entity_idx` ON `audit_logs` (`entity_type`,`entity_id`);--> statement-breakpoint
CREATE TABLE `automation_scripts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`story_id` integer NOT NULL,
	`file_name` text NOT NULL,
	`staged_path` text NOT NULL,
	`target_path` text NOT NULL,
	`code` text NOT NULL,
	`code_hash` text NOT NULL,
	`status` text DEFAULT 'staged' NOT NULL,
	`test_case_ids` text NOT NULL,
	`validation` text,
	`generation_notes` text,
	`provider` text NOT NULL,
	`is_mock` integer DEFAULT false NOT NULL,
	`superseded_by` integer,
	`approved_by` text,
	`promoted_at` text,
	`created_by` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `scripts_story_idx` ON `automation_scripts` (`story_id`);--> statement-breakpoint
CREATE TABLE `bugs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`story_id` integer,
	`test_case_id` integer,
	`execution_result_id` integer,
	`failure_analysis_id` integer,
	`title` text NOT NULL,
	`repro_steps` text NOT NULL,
	`expected_result` text NOT NULL,
	`actual_result` text NOT NULL,
	`severity` text NOT NULL,
	`priority` integer NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`ado_bug_id` integer,
	`dedupe_key` text NOT NULL,
	`created_by` text NOT NULL,
	`approved_by` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`published_at` text
);
--> statement-breakpoint
CREATE TABLE `execution_requests` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`story_id` integer,
	`environment` text NOT NULL,
	`scope` text NOT NULL,
	`state` text DEFAULT 'pending_approval' NOT NULL,
	`test_case_ids` text NOT NULL,
	`spec_files` text NOT NULL,
	`grep` text,
	`requested_by` text NOT NULL,
	`approved_by` text,
	`requested_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`started_at` text,
	`finished_at` text,
	`exit_code` integer,
	`run_dir` text,
	`log_tail` text DEFAULT '' NOT NULL,
	`summary` text,
	`analyzer_summary` text,
	`ado_run_id` integer,
	`error` text
);
--> statement-breakpoint
CREATE TABLE `execution_results` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`execution_id` integer NOT NULL,
	`test_case_id` integer,
	`title` text NOT NULL,
	`file` text,
	`playwright_test_id` text,
	`status` text NOT NULL,
	`duration_ms` integer DEFAULT 0 NOT NULL,
	`retries` integer DEFAULT 0 NOT NULL,
	`error_message` text,
	`error_stack` text,
	`stdout` text,
	`analyzer_entry` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`execution_id`) REFERENCES `execution_requests`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `results_exec_idx` ON `execution_results` (`execution_id`);--> statement-breakpoint
CREATE INDEX `results_case_idx` ON `execution_results` (`test_case_id`);--> statement-breakpoint
CREATE TABLE `failure_analyses` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`execution_result_id` integer NOT NULL,
	`category` text NOT NULL,
	`confidence` real NOT NULL,
	`root_cause` text NOT NULL,
	`evidence` text NOT NULL,
	`recommended_action` text NOT NULL,
	`proposed_script_fix` text,
	`bug_draft` text,
	`source` text NOT NULL,
	`provider` text,
	`is_mock` integer DEFAULT false NOT NULL,
	`review_status` text DEFAULT 'pending' NOT NULL,
	`reviewed_by` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`execution_result_id`) REFERENCES `execution_results`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `fa_result_idx` ON `failure_analyses` (`execution_result_id`);--> statement-breakpoint
CREATE TABLE `impact_analyses` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`story_id` integer NOT NULL,
	`version` integer NOT NULL,
	`analysis` text NOT NULL,
	`provider` text NOT NULL,
	`model` text,
	`is_mock` integer DEFAULT false NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`story_id`) REFERENCES `user_stories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `impact_story_version_idx` ON `impact_analyses` (`story_id`,`version`);--> statement-breakpoint
CREATE TABLE `requirements` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`story_id` integer NOT NULL,
	`analysis_id` integer NOT NULL,
	`key` text NOT NULL,
	`kind` text NOT NULL,
	`text` text NOT NULL,
	`source` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`story_id`) REFERENCES `user_stories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `requirements_story_idx` ON `requirements` (`story_id`,`analysis_id`);--> statement-breakpoint
CREATE TABLE `test_case_approvals` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`test_case_id` integer NOT NULL,
	`action` text NOT NULL,
	`actor` text NOT NULL,
	`comment` text,
	`snapshot` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`test_case_id`) REFERENCES `test_cases`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `approvals_case_idx` ON `test_case_approvals` (`test_case_id`);--> statement-breakpoint
CREATE TABLE `test_case_mappings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`test_case_id` integer NOT NULL,
	`story_id` integer NOT NULL,
	`ado_test_case_id` integer,
	`ado_plan_id` integer,
	`ado_suite_id` integer,
	`script_id` integer,
	`script_path` text,
	`playwright_test_id` text,
	`automated_test_guid` text,
	`automation_associated_at` text,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`test_case_id`) REFERENCES `test_cases`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mappings_case_idx` ON `test_case_mappings` (`test_case_id`);--> statement-breakpoint
CREATE TABLE `test_cases` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`story_id` integer NOT NULL,
	`analysis_id` integer,
	`generation_batch` text,
	`origin` text DEFAULT 'generated' NOT NULL,
	`ado_test_case_id` integer,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`preconditions` text DEFAULT '[]' NOT NULL,
	`test_data` text DEFAULT '[]' NOT NULL,
	`priority` integer DEFAULT 2 NOT NULL,
	`test_type` text NOT NULL,
	`module` text DEFAULT '' NOT NULL,
	`case_type` text DEFAULT 'All' NOT NULL,
	`automation_feasibility` text DEFAULT 'Medium' NOT NULL,
	`feasibility_reason` text DEFAULT '' NOT NULL,
	`automation_status` text DEFAULT 'Not Automated' NOT NULL,
	`review_status` text DEFAULT 'draft' NOT NULL,
	`covers_criteria` text DEFAULT '[]' NOT NULL,
	`duplicate_status` text DEFAULT 'new' NOT NULL,
	`duplicate_of` text,
	`duplicate_reason` text,
	`similarity` real,
	`last_execution_status` text,
	`content_hash` text NOT NULL,
	`deleted_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`story_id`) REFERENCES `user_stories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `test_cases_story_idx` ON `test_cases` (`story_id`);--> statement-breakpoint
CREATE INDEX `test_cases_ado_idx` ON `test_cases` (`ado_test_case_id`);--> statement-breakpoint
CREATE TABLE `test_steps` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`test_case_id` integer NOT NULL,
	`step_no` integer NOT NULL,
	`action` text NOT NULL,
	`expected` text DEFAULT '' NOT NULL,
	FOREIGN KEY (`test_case_id`) REFERENCES `test_cases`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `test_steps_case_idx` ON `test_steps` (`test_case_id`);--> statement-breakpoint
CREATE TABLE `user_stories` (
	`id` integer PRIMARY KEY NOT NULL,
	`type` text DEFAULT 'User Story' NOT NULL,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`acceptance_criteria` text DEFAULT '' NOT NULL,
	`assigned_to` text,
	`state` text,
	`priority` integer,
	`tags` text DEFAULT '[]' NOT NULL,
	`area_path` text,
	`iteration_path` text,
	`url` text,
	`relations` text DEFAULT '{}' NOT NULL,
	`existing_test_cases` text DEFAULT '[]' NOT NULL,
	`source` text DEFAULT 'azure' NOT NULL,
	`fetched_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
