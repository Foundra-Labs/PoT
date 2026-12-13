CREATE TABLE `site_activity` (
	`id` text PRIMARY KEY NOT NULL,
	`recorded_at` integer NOT NULL,
	`browser` text NOT NULL,
	`visit` text NOT NULL,
	`page` text NOT NULL,
	`kind` text NOT NULL,
	`previous` text,
	`source` text
);
--> statement-breakpoint
CREATE INDEX `site_activity_time` ON `site_activity` (`recorded_at`);