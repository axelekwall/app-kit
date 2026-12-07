CREATE TABLE `__new_list` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`note` text
);
--> statement-breakpoint
INSERT INTO `__new_list`(`id`, `name`) SELECT `id`, `name` FROM `list`;--> statement-breakpoint
DROP TABLE `list`;--> statement-breakpoint
ALTER TABLE `__new_list` RENAME TO `list`;--> statement-breakpoint
CREATE TABLE `item` (
	`id` text PRIMARY KEY,
	`list_id` text NOT NULL,
	CONSTRAINT `fk_item_list_id_list_id_fk` FOREIGN KEY (`list_id`) REFERENCES `list`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `item_list` ON `item` (`list_id`);
