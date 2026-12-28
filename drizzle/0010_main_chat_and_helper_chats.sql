ALTER TABLE `delegations` ADD `helper_chat_id` text REFERENCES conversations(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `projects` ADD `main_chat_id` text REFERENCES conversations(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `projects` ADD `memory_json` text DEFAULT '{}' NOT NULL;