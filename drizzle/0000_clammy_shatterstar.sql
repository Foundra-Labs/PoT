CREATE TABLE `wallet_claims` (
	`id` text PRIMARY KEY NOT NULL,
	`wallet` text NOT NULL,
	`statement` text NOT NULL,
	`signature` text NOT NULL,
	`created_at` text NOT NULL,
	`status` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `claims_wallet` ON `wallet_claims` (`wallet`);--> statement-breakpoint
CREATE TABLE `evidence_log` (
	`sequence` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`event_id` text NOT NULL,
	`hash` text NOT NULL,
	`previous_hash` text NOT NULL,
	`kind` text NOT NULL,
	`subject` text NOT NULL,
	`body_json` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `evidence_event_id` ON `evidence_log` (`event_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `evidence_hash` ON `evidence_log` (`hash`);--> statement-breakpoint
CREATE INDEX `evidence_subject` ON `evidence_log` (`subject`);--> statement-breakpoint
CREATE TABLE `index_jobs` (
	`signature` text PRIMARY KEY NOT NULL,
	`slot` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`not_before` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`source` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `jobs_status_time` ON `index_jobs` (`status`,`not_before`);--> statement-breakpoint
CREATE TABLE `launches` (
	`mint` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`symbol` text NOT NULL,
	`signature` text NOT NULL,
	`payer` text NOT NULL,
	`creator` text NOT NULL,
	`launched_at` text,
	`first_seen` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `launches_creator` ON `launches` (`creator`);--> statement-breakpoint
CREATE INDEX `launches_payer` ON `launches` (`payer`);--> statement-breakpoint
CREATE TABLE `leases` (
	`name` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`expires` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `reports` (
	`id` text PRIMARY KEY NOT NULL,
	`mint` text NOT NULL,
	`body_json` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `reports_mint_time` ON `reports` (`mint`,`created_at`);--> statement-breakpoint
CREATE TABLE `automation_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`status` text NOT NULL,
	`metrics_json` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `runs_started` ON `automation_runs` (`started_at`);--> statement-breakpoint
CREATE TABLE `system_state` (
	`key` text PRIMARY KEY NOT NULL,
	`value_json` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `scan_targets` (
	`address` text PRIMARY KEY NOT NULL,
	`input` text NOT NULL,
	`source` text NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`next_scan` integer DEFAULT 0 NOT NULL,
	`last_scan` integer,
	`failures` integer DEFAULT 0 NOT NULL,
	`last_error` text
);
--> statement-breakpoint
CREATE TABLE `wallet_touches` (
	`id` text PRIMARY KEY NOT NULL,
	`mint` text NOT NULL,
	`wallet` text NOT NULL,
	`role` text NOT NULL,
	`signature` text NOT NULL,
	`related_wallet` text,
	`amount_lamports` text,
	`at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `touches_wallet` ON `wallet_touches` (`wallet`);--> statement-breakpoint
CREATE INDEX `touches_mint` ON `wallet_touches` (`mint`);