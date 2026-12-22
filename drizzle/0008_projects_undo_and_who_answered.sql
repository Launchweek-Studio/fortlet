CREATE TABLE `file_steps` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`message_id` text NOT NULL,
	`kind` text NOT NULL,
	`before` text,
	`after` text,
	`files_json` text DEFAULT '[]' NOT NULL,
	`file_count` integer DEFAULT 0 NOT NULL,
	`not_covered_json` text DEFAULT '[]' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `projects` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`folder` text NOT NULL,
	`freedom` text DEFAULT 'free' NOT NULL,
	`sites_json` text DEFAULT '[]' NOT NULL,
	`leave_out_from` integer,
	`undo_bytes` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `projects_folder_unique` ON `projects` (`folder`);--> statement-breakpoint
ALTER TABLE `conversations` ADD `project_id` text REFERENCES projects(id);--> statement-breakpoint
ALTER TABLE `messages` ADD `model` text;