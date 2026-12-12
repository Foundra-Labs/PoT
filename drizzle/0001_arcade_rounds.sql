CREATE TABLE `arcade_rounds` (
	`id` text PRIMARY KEY NOT NULL,
	`server_seed` text NOT NULL,
	`issued_at` integer NOT NULL,
	`player_seed` text,
	`pick` text,
	`settled_at` integer
);
--> statement-breakpoint
CREATE INDEX `arcade_rounds_issued` ON `arcade_rounds` (`issued_at`);