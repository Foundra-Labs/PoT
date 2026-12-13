CREATE TABLE `scan_attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`tool` text NOT NULL,
	`entry` text NOT NULL,
	`observed_at` integer NOT NULL,
	`started_at` integer,
	`finished_at` integer,
	`outcome` text,
	`elapsed` integer
);
--> statement-breakpoint
CREATE INDEX `scan_attempts_start` ON `scan_attempts` (`started_at`);--> statement-breakpoint
CREATE INDEX `scan_attempts_retention` ON `scan_attempts` (`observed_at`);