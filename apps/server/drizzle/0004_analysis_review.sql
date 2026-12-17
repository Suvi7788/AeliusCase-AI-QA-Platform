CREATE TABLE `failure_analysis_reviews` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`analysis_id` integer NOT NULL,
	`action` text NOT NULL,
	`decision` text,
	`previous_status` text NOT NULL,
	`new_status` text NOT NULL,
	`comment` text,
	`actor` text NOT NULL,
	`action_type` text NOT NULL,
	`batch_id` integer,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`analysis_id`) REFERENCES `failure_analyses`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `fa_reviews_analysis_idx` ON `failure_analysis_reviews` (`analysis_id`);--> statement-breakpoint
CREATE TABLE `review_batches` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`request_key` text NOT NULL,
	`action` text NOT NULL,
	`scope` text NOT NULL,
	`actor` text NOT NULL,
	`comment` text,
	`requested` integer NOT NULL,
	`updated` text NOT NULL,
	`failed` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `review_batches_request_key_unique` ON `review_batches` (`request_key`);--> statement-breakpoint
ALTER TABLE `failure_analyses` ADD `review_decision` text;--> statement-breakpoint
ALTER TABLE `failure_analyses` ADD `reviewed_at` text;--> statement-breakpoint
ALTER TABLE `failure_analyses` ADD `review_comment` text;--> statement-breakpoint
ALTER TABLE `failure_analyses` ADD `review_version` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `fa_review_idx` ON `failure_analyses` (`review_status`);--> statement-breakpoint
-- Backfill: the detailed decision moves to review_decision; review_status becomes pending | approved | dismissed.
UPDATE `failure_analyses` SET `review_decision` = `review_status` WHERE `review_status` <> 'pending';
--> statement-breakpoint
UPDATE `failure_analyses` SET `review_status` = 'approved' WHERE `review_status` IN ('confirmed_defect', 'fix_accepted');
--> statement-breakpoint
-- Review time and comment of existing reviews, from the audit trail (latest review action per analysis).
UPDATE `failure_analyses` SET
  `reviewed_at` = (SELECT a.`created_at` FROM `audit_logs` a WHERE a.`entity_type` = 'failure_analysis' AND a.`entity_id` = CAST(`failure_analyses`.`id` AS TEXT) AND a.`action` IN ('failure.confirm_defect', 'failure.dismiss', 'failure.accept_fix') ORDER BY a.`id` DESC LIMIT 1),
  `review_comment` = (SELECT json_extract(a.`details`, '$.comment') FROM `audit_logs` a WHERE a.`entity_type` = 'failure_analysis' AND a.`entity_id` = CAST(`failure_analyses`.`id` AS TEXT) AND a.`action` IN ('failure.confirm_defect', 'failure.dismiss', 'failure.accept_fix') ORDER BY a.`id` DESC LIMIT 1),
  `review_version` = 1
WHERE `review_status` <> 'pending';
--> statement-breakpoint
INSERT INTO `failure_analysis_reviews` (`analysis_id`, `action`, `decision`, `previous_status`, `new_status`, `comment`, `actor`, `action_type`, `created_at`)
SELECT `id`, CASE WHEN `review_status` = 'dismissed' THEN 'dismiss' ELSE 'approve' END, `review_decision`, 'pending', `review_status`, `review_comment`, COALESCE(`reviewed_by`, 'unknown'), 'migrated', COALESCE(`reviewed_at`, `created_at`)
FROM `failure_analyses` WHERE `review_status` <> 'pending';
