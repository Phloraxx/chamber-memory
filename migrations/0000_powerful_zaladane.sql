CREATE TABLE `evidence` (
	`fact` text NOT NULL,
	`source` text NOT NULL,
	`session` text NOT NULL,
	`message` text NOT NULL,
	`time` text NOT NULL,
	`quote` text NOT NULL,
	FOREIGN KEY (`fact`) REFERENCES `facts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `evidence_fact_source_session_message_quote_unique` ON `evidence` (`fact`,`source`,`session`,`message`,`quote`);--> statement-breakpoint
CREATE TABLE `facts` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`scope` text NOT NULL,
	`key` text NOT NULL,
	`category` text NOT NULL,
	`text` text NOT NULL,
	`event_date` text,
	`standing` integer NOT NULL,
	`valid_from` text NOT NULL,
	`valid_until` text,
	`recorded_at` text NOT NULL,
	`supersedes` text
);
--> statement-breakpoint
CREATE INDEX `facts_scope_key` ON `facts` (`owner`,`scope`,`key`,`valid_until`);--> statement-breakpoint
CREATE TABLE `jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`kind` text NOT NULL,
	`session` text NOT NULL,
	`payload` text,
	`status` text NOT NULL,
	`attempts` integer NOT NULL,
	`available` integer NOT NULL,
	`lease` text,
	`expires` integer,
	`error` text
);
--> statement-breakpoint
CREATE INDEX `jobs_ready` ON `jobs` (`status`,`available`);--> statement-breakpoint
CREATE TABLE `suppressions` (
	`id` text PRIMARY KEY NOT NULL
);
