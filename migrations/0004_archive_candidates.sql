CREATE TABLE `archive_candidates` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`scope` text NOT NULL,
	`archive` text NOT NULL,
	`original_id` text NOT NULL,
	`version` text NOT NULL,
	`category` text NOT NULL,
	`text` text NOT NULL,
	`source_time` text NOT NULL,
	`valid_from` text,
	`valid_until` text
);
--> statement-breakpoint
CREATE INDEX `archive_candidates_owner_scope` ON `archive_candidates` (`owner`,`scope`,`source_time`);--> statement-breakpoint
CREATE INDEX `jobs_session` ON `jobs` (`session`,`status`);