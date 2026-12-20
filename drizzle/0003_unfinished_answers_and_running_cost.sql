ALTER TABLE `conversations` ADD `session_cost_usd` real;--> statement-breakpoint
ALTER TABLE `conversations` ADD `draft_md` text;--> statement-breakpoint
UPDATE `conversations` SET `session_cost_usd` = (SELECT max(`cost_usd`) FROM `messages` WHERE `messages`.`conversation_id` = `conversations`.`id`);
