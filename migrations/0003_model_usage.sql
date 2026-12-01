CREATE TABLE `model_usage` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`day` text NOT NULL,
	`kind` text NOT NULL,
	`calls` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `model_usage_owner_day` ON `model_usage` (`owner`,`day`);