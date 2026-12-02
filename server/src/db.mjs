import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export function openDb(dir) {
	fs.mkdirSync(dir, { recursive: true });
	const db = new DatabaseSync(path.join(dir, 'chat.db'));
	db.exec(`
		PRAGMA journal_mode = WAL;
		PRAGMA synchronous = NORMAL;
		CREATE TABLE IF NOT EXISTS messages (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			ts INTEGER NOT NULL,
			ch TEXT NOT NULL,            -- global | local | system
			world TEXT,                  -- world whose chat this is (local/system) or sender's world (global)
			sender TEXT,
			sender_uuid TEXT,
			text TEXT NOT NULL,
			text_lc TEXT NOT NULL,
			json TEXT,
			key TEXT NOT NULL,
			visible INTEGER NOT NULL DEFAULT 1,
			reporters INTEGER NOT NULL DEFAULT 1
		);
		CREATE INDEX IF NOT EXISTS messages_key ON messages(key);
		CREATE INDEX IF NOT EXISTS messages_vis ON messages(visible, id);
		CREATE INDEX IF NOT EXISTS messages_world ON messages(visible, ch, world, id);
		CREATE TABLE IF NOT EXISTS message_reporters (
			message_id INTEGER NOT NULL,
			uuid TEXT NOT NULL,
			PRIMARY KEY (message_id, uuid)
		) WITHOUT ROWID;
		CREATE TABLE IF NOT EXISTS users (
			uuid TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			first_seen INTEGER NOT NULL,
			last_seen INTEGER NOT NULL,
			version TEXT,
			msgs INTEGER NOT NULL DEFAULT 0
		);
		CREATE TABLE IF NOT EXISTS worlds (
			name TEXT PRIMARY KEY,
			first_seen INTEGER NOT NULL,
			last_seen INTEGER NOT NULL
		);
		CREATE TABLE IF NOT EXISTS skins (
			name_lc TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			url TEXT NOT NULL,
			updated INTEGER NOT NULL
		);
		CREATE TABLE IF NOT EXISTS kv (
			k TEXT PRIMARY KEY,
			v TEXT NOT NULL
		);
	`);
	return db;
}
