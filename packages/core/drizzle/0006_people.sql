CREATE TABLE `interactions` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`ref_no` integer NOT NULL,
	`person_id` text NOT NULL,
	`project_id` text,
	`at` text NOT NULL,
	`channel` text DEFAULT 'other' NOT NULL,
	`direction` text DEFAULT 'note' NOT NULL,
	`summary` text NOT NULL,
	`body` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `interactions_ref` ON `interactions` (`ref_no`);--> statement-breakpoint
CREATE INDEX `interactions_person` ON `interactions` (`person_id`,`at`);--> statement-breakpoint
CREATE TABLE `meetings` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`ref_no` integer NOT NULL,
	`person_id` text NOT NULL,
	`project_id` text,
	`title` text NOT NULL,
	`starts_at` text NOT NULL,
	`timezone` text,
	`minutes` integer DEFAULT 30 NOT NULL,
	`link` text,
	`status` text DEFAULT 'proposed' NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `meetings_ref` ON `meetings` (`ref_no`);--> statement-breakpoint
CREATE INDEX `meetings_start` ON `meetings` (`status`,`starts_at`);--> statement-breakpoint
CREATE TABLE `person_projects` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`person_id` text NOT NULL,
	`project_id` text NOT NULL,
	`stage` text DEFAULT 'new' NOT NULL
);
--> statement-breakpoint
CREATE INDEX `person_projects_project` ON `person_projects` (`project_id`);--> statement-breakpoint
CREATE TABLE `resources` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`ref_no` integer NOT NULL,
	`project_id` text,
	`title` text NOT NULL,
	`location` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `resources_ref` ON `resources` (`ref_no`);--> statement-breakpoint
CREATE TABLE `shares` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`resource_id` text NOT NULL,
	`person_id` text NOT NULL,
	`shared_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `shares_person` ON `shares` (`person_id`);--> statement-breakpoint
ALTER TABLE `commitments` ADD `remind_at` text;--> statement-breakpoint
ALTER TABLE `commitments` ADD `draft` text;--> statement-breakpoint
ALTER TABLE `commitments` ADD `unless_reply` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `people` ADD `role` text;--> statement-breakpoint
ALTER TABLE `people` ADD `org` text;--> statement-breakpoint
ALTER TABLE `people` ADD `location` text;--> statement-breakpoint
ALTER TABLE `people` ADD `timezone` text;--> statement-breakpoint
ALTER TABLE `people` ADD `email` text;--> statement-breakpoint
ALTER TABLE `people` ADD `url` text;