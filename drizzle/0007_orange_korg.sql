CREATE TABLE `client_duplicate_decisions` (
	`id` int AUTO_INCREMENT NOT NULL,
	`organization_id` int NOT NULL,
	`user_id` int,
	`client_id` int,
	`decision` varchar(40) NOT NULL,
	`risk` varchar(16) NOT NULL,
	`conflict_client_ids` text NOT NULL,
	`reasons` text NOT NULL,
	`justification` varchar(500) NOT NULL DEFAULT '',
	`created_at` varchar(35) NOT NULL,
	CONSTRAINT `client_duplicate_decisions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `clients` ADD `whatsapp` varchar(40) DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `client_duplicate_decisions` ADD CONSTRAINT `client_duplicate_decisions_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `client_duplicate_decisions` ADD CONSTRAINT `client_duplicate_decisions_client_id_clients_id_fk` FOREIGN KEY (`client_id`) REFERENCES `clients`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `idx_client_duplicate_decisions_org` ON `client_duplicate_decisions` (`organization_id`);--> statement-breakpoint
CREATE INDEX `idx_client_duplicate_decisions_client` ON `client_duplicate_decisions` (`client_id`);--> statement-breakpoint
CREATE INDEX `idx_client_duplicate_decisions_created` ON `client_duplicate_decisions` (`created_at`);
