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
		CREATE INDEX IF NOT EXISTS messages_sender ON messages(sender COLLATE NOCASE, id);
		CREATE INDEX IF NOT EXISTS messages_ts ON messages(ts);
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
		-- when a world's tab list was being watched by at least one mod user
		CREATE TABLE IF NOT EXISTS coverage (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			world TEXT NOT NULL,
			start INTEGER NOT NULL,
			"end" INTEGER NOT NULL
		);
		CREATE INDEX IF NOT EXISTS coverage_time ON coverage("end", start);
		-- when a player was seen in a world's tab list
		CREATE TABLE IF NOT EXISTS presence (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT NOT NULL,
			name_lc TEXT NOT NULL,
			world TEXT NOT NULL,
			start INTEGER NOT NULL,
			"end" INTEGER NOT NULL
		);
		CREATE INDEX IF NOT EXISTS presence_name ON presence(name_lc, "end");
		CREATE INDEX IF NOT EXISTS presence_end ON presence("end", start);
		CREATE INDEX IF NOT EXISTS presence_start ON presence(start);
		-- browsers linked to a Minecraft account (token stored hashed)
		CREATE TABLE IF NOT EXISTS web_sessions (
			token_hash TEXT PRIMARY KEY,
			uuid TEXT NOT NULL,
			name TEXT NOT NULL,
			created INTEGER NOT NULL,
			last_used INTEGER NOT NULL
		);
		CREATE TABLE IF NOT EXISTS kv (
			k TEXT PRIMARY KEY,
			v TEXT NOT NULL
		);
	`);
	// columns added after the first release
	const addColumn = (table, col, def) => {
		const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
		if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
	};
	addColumn('messages', 'expected', 'INTEGER NOT NULL DEFAULT 0'); // other mod users who should have seen it
	addColumn('messages', 'checked', 'INTEGER NOT NULL DEFAULT 1');
	addColumn('message_reporters', 'hash', 'TEXT');
	addColumn('users', 'agree', 'INTEGER NOT NULL DEFAULT 0');
	addColumn('users', 'mismatch', 'INTEGER NOT NULL DEFAULT 0');
	addColumn('users', 'unconfirmed', 'INTEGER NOT NULL DEFAULT 0');
	addColumn('users', 'status', "TEXT NOT NULL DEFAULT 'ok'"); // ok | suspect | blocked | trusted
	addColumn('users', 'status_manual', 'INTEGER NOT NULL DEFAULT 0');
	// PepeChat ID: the order in which players got the mod (1 = first). Never changes once given.
	addColumn('users', 'num', 'INTEGER');
	addColumn('users', 'silent_updates', 'INTEGER NOT NULL DEFAULT 0'); // also tell about [silent] releases
	addColumn('users', 'feed_worlds', "TEXT NOT NULL DEFAULT '[]'"); // other worlds' chats shown in game
	// 1 when the login itself proved the player was on the server (login phrase seen in chat)
	addColumn('web_sessions', 'proven', 'INTEGER NOT NULL DEFAULT 0');
	addColumn('users', 'joins', 'INTEGER NOT NULL DEFAULT 0'); // server joins with the mod (1.0.4+)
	const missing = db.prepare('SELECT rowid AS r FROM users WHERE num IS NULL ORDER BY first_seen, rowid').all();
	if (missing.length) {
		let next = db.prepare('SELECT COALESCE(MAX(num), 0) AS n FROM users').get().n;
		const set = db.prepare('UPDATE users SET num = ? WHERE rowid = ?');
		db.exec('BEGIN');
		for (const { r } of missing) set.run(++next, r);
		db.exec('COMMIT');
	}
	db.exec(`
		CREATE UNIQUE INDEX IF NOT EXISTS users_num ON users(num);
	`);
	db.exec(`
		CREATE TABLE IF NOT EXISTS message_variants (
			message_id INTEGER NOT NULL,
			hash TEXT NOT NULL,
			text TEXT NOT NULL,
			json TEXT,
			PRIMARY KEY (message_id, hash)
		) WITHOUT ROWID;
		CREATE INDEX IF NOT EXISTS messages_check ON messages(checked, ts);
		CREATE INDEX IF NOT EXISTS reporters_uuid ON message_reporters(uuid, message_id);
	`);

	// X REGEXP Y calls regexp(Y, X); compiled patterns are cached.
	const cache = new Map();
	db.function('regexp', { deterministic: true }, (re, text) => {
		let r = cache.get(re);
		if (!r) {
			r = new RegExp(re, 'iu');
			if (cache.size > 200) cache.clear();
			cache.set(re, r);
		}
		return r.test(text ?? '') ? 1 : 0;
	});
	return db;
}
