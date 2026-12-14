-- The tables of @axelekwall/app-kit/auth. Copy this folder into the app's migrations/.
-- The scope is checked by the code that writes and reads it, against the app's scopes.
CREATE TABLE `access_keys` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`prefix` text NOT NULL,
	`hash` text NOT NULL UNIQUE,
	`scope` text NOT NULL,
	`master_fingerprint` text NOT NULL,
	`created_at` text NOT NULL,
	`last_used_at` text,
	`expires_at` text,
	`revoked_at` text,
	CONSTRAINT "access_keys_scope_present" CHECK(length("scope") BETWEEN 1 AND 64),
	CONSTRAINT "access_keys_name_present" CHECK(length(trim("name")) BETWEEN 1 AND 64)
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY,
	`id_hash` text NOT NULL UNIQUE,
	`key_id` text,
	`master_fingerprint` text NOT NULL,
	`user_agent` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	`last_seen_at` text NOT NULL,
	`expires_at` text NOT NULL,
	CONSTRAINT `fk_sessions_key_id_access_keys_id_fk` FOREIGN KEY (`key_id`) REFERENCES `access_keys`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `sessions_key_id` ON `sessions` (`key_id`);
