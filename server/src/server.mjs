import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.mjs';
import { classify, skinsFromJson, slimJson } from './parse.mjs';
import { EmojiStore } from './emoji.mjs';
import { startTelegram } from './telegram.mjs';
import { playerStats } from './profile.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.resolve(HERE, '../public');
const PORT = +(process.env.PORT || 8792);
const HOST = process.env.HOST || '127.0.0.1';
const DATA = process.env.DATA_DIR || path.resolve(HERE, '../data');
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
// Minecraft accounts with full access on the site (ban_word).
const LOGIN_HINT_EVERY = 100;
// how world tabs are listed (after the global chat); worlds not named here go last
const WORLD_ORDER = ['Лобби', 'Ресурсы #1', 'Постройки #1', 'Постройки #2', 'Фермы', 'Торговля', 'Ресурсы #2'];
const ADMIN_UUIDS = new Set((process.env.ADMIN_UUIDS || '3d3817c8-a963-426a-88ea-7aa0313963eb').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean));
const REPO = process.env.GITHUB_REPO || 'Vadyanik/ppl-chat';
const DEV_AUTH = process.env.DEV_AUTH === '1'; // skips Mojang check, local testing only

const ONLINE_MS = 50_000;
const log = (...a) => console.log(new Date().toISOString(), ...a);

const db = openDb(DATA);
// The PepeLand pack always wins over the optional Twemoji packs (merged in the browser).
const emojiPacks = {
	pepeland: new EmojiStore(DATA, log, 'pepelandrp', 'pepeland'),
	twemoji9: new EmojiStore(DATA, log, 'pixel-twemoji-9x', 'twemoji9'),
	twemoji18: new EmojiStore(DATA, log, 'pixel-twemoji-18x', 'twemoji18'),
};
const emoji = emojiPacks.pepeland;

// ---------- prepared statements ----------
const q = {
	findByKey: db.prepare('SELECT id, ts, ch, json, text, visible, reporters, world FROM messages WHERE key = ? ORDER BY id DESC LIMIT 1'),
	insertMsg: db.prepare(`INSERT INTO messages (ts, ch, world, sender, sender_uuid, text, text_lc, json, key, visible, reporters)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`),
	addReporter: db.prepare('INSERT OR IGNORE INTO message_reporters (message_id, uuid, hash) VALUES (?, ?, ?)'),
	addVariant: db.prepare('INSERT OR IGNORE INTO message_variants (message_id, hash, text, json) VALUES (?, ?, ?, ?)'),
	variantVotes: db.prepare(`SELECT r.hash, COUNT(*) n, v.text, v.json FROM message_reporters r
		JOIN message_variants v ON v.message_id = r.message_id AND v.hash = r.hash
		WHERE r.message_id = ? GROUP BY r.hash ORDER BY n DESC`),
	setExpected: db.prepare('UPDATE messages SET expected = ?, checked = 0 WHERE id = ?'),
	toCheck: db.prepare("SELECT id, visible FROM messages WHERE checked = 0 AND ts < ? LIMIT 500"),
	markChecked: db.prepare('UPDATE messages SET checked = 1 WHERE id = ?'),
	reportersOf: db.prepare('SELECT uuid, hash FROM message_reporters WHERE message_id = ?'),
	expectedOf: db.prepare('SELECT expected FROM messages WHERE id = ?'),
	trustAdd: db.prepare('UPDATE users SET agree = agree + ?, mismatch = mismatch + ?, unconfirmed = unconfirmed + ? WHERE uuid = ?'),
	trustGet: db.prepare('SELECT agree, mismatch, unconfirmed, status, status_manual FROM users WHERE uuid = ?'),
	setStatus: db.prepare('UPDATE users SET status = ?, status_manual = ? WHERE uuid = ?'),
	setVisible: db.prepare('UPDATE messages SET visible = ? WHERE id = ?'),
	// player messages that nobody but this user reported
	setSoloVisible: db.prepare(`UPDATE messages SET visible = ? WHERE ch IN ('global', 'local') AND id IN (
		SELECT r.message_id FROM message_reporters r WHERE r.uuid = ?
		AND NOT EXISTS (SELECT 1 FROM message_reporters o WHERE o.message_id = r.message_id AND o.uuid != r.uuid))`),
	countReporters: db.prepare('SELECT COUNT(*) AS n FROM message_reporters WHERE message_id = ?'),
	updateReporters: db.prepare('UPDATE messages SET reporters = ?, visible = ? WHERE id = ?'),
	replaceJson: db.prepare('UPDATE messages SET json = ?, text = ?, world = ? WHERE id = ?'),
	getMsg: db.prepare(`SELECT m.id, m.ts, m.ch, m.world, m.sender, m.text, m.json, s.url AS skin
		FROM messages m LEFT JOIN skins s ON s.name_lc = lower(m.sender) WHERE m.id = ?`),
	upsertUser: db.prepare(`INSERT INTO users (uuid, name, first_seen, last_seen, version, num) VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(num), 0) + 1 FROM users))
		ON CONFLICT(uuid) DO UPDATE SET name = excluded.name, last_seen = excluded.last_seen, version = excluded.version`),
	touchUser: db.prepare('UPDATE users SET last_seen = ?, msgs = msgs + ? WHERE uuid = ?'),
	userByUuid: db.prepare('SELECT version, last_seen, num, silent_updates FROM users WHERE uuid = ?'),
	setSilentUpdates: db.prepare('UPDATE users SET silent_updates = ? WHERE uuid = ?'),
	getFeedWorlds: db.prepare('SELECT feed_worlds FROM users WHERE uuid = ?'),
	setFeedWorlds: db.prepare('UPDATE users SET feed_worlds = ? WHERE uuid = ?'),
	countUsers: db.prepare('SELECT COUNT(*) AS n FROM users'),
	lastMsgId: db.prepare('SELECT MAX(id) AS id FROM messages'),
	feed: db.prepare(`SELECT id, world, text, json FROM messages WHERE id > ? AND visible = 1 AND ch = 'local' AND world IN (SELECT value FROM json_each(?)) AND world != ? ORDER BY id LIMIT 50`),
	allUsers: db.prepare('SELECT uuid, name, num, first_seen, last_seen, version, msgs, agree, mismatch, unconfirmed, status, status_manual FROM users ORDER BY last_seen DESC'),
	upsertWorld: db.prepare(`INSERT INTO worlds (name, first_seen, last_seen) VALUES (?, ?, ?)
		ON CONFLICT(name) DO UPDATE SET last_seen = excluded.last_seen`),
	allWorlds: db.prepare(`SELECT name, first_seen, last_seen FROM worlds ORDER BY CASE name ${WORLD_ORDER.map((w, i) => `WHEN '${w}' THEN ${i}`).join(' ')} ELSE ${WORLD_ORDER.length} END, first_seen`),
	upsertSkin: db.prepare(`INSERT INTO skins (name_lc, name, url, updated) VALUES (?, ?, ?, ?)
		ON CONFLICT(name_lc) DO UPDATE SET name = excluded.name, url = excluded.url, updated = excluded.updated`),
	covInsert: db.prepare('INSERT INTO coverage (world, start, "end") VALUES (?, ?, ?)'),
	covExtend: db.prepare('UPDATE coverage SET "end" = ? WHERE id = ?'),
	covRange: db.prepare('SELECT world, start, "end" FROM coverage WHERE "end" >= ? AND start <= ? ORDER BY start'),
	presInsert: db.prepare('INSERT INTO presence (name, name_lc, world, start, "end") VALUES (?, ?, ?, ?, ?)'),
	presExtend: db.prepare('UPDATE presence SET "end" = ?, name = ? WHERE id = ?'),
	presRange: db.prepare('SELECT name, world, start, "end" FROM presence WHERE name_lc = ? AND "end" >= ? AND start <= ? ORDER BY start'),
	presLast: db.prepare('SELECT name, world, start, "end" FROM presence WHERE name_lc = ? ORDER BY "end" DESC LIMIT 1'),
	presAt: db.prepare('SELECT name, world, start FROM presence WHERE "end" >= ? AND start <= ? ORDER BY start'),
	presEvents: db.prepare(`SELECT start AS ts, name, world, 1 AS "join" FROM presence WHERE start BETWEEN $a AND $b
		UNION ALL SELECT "end", name, world, 0 FROM presence WHERE "end" BETWEEN $a AND $b ORDER BY ts`),
	presWorld: db.prepare('SELECT start, "end" FROM presence WHERE world = ? AND "end" > start ORDER BY start'),
	covWorld: db.prepare('SELECT start, "end" FROM coverage WHERE world = ? AND "end" > start'),
	covFirst: db.prepare('SELECT MIN(start) AS t FROM coverage'),
	webGet: db.prepare('SELECT uuid, name, proven FROM web_sessions WHERE token_hash = ?'),
	webInsert: db.prepare('INSERT INTO web_sessions (token_hash, uuid, name, created, last_used, proven) VALUES (?, ?, ?, ?, ?, ?)'),
	// a message by this player that at least two mod users saw in game
	witnessed: db.prepare('SELECT 1 FROM messages WHERE sender = ? COLLATE NOCASE AND sender_uuid = ? AND visible = 1 AND reporters >= 2 LIMIT 1'),
	webTouch: db.prepare('UPDATE web_sessions SET last_used = ? WHERE token_hash = ?'),
	webDelete: db.prepare('DELETE FROM web_sessions WHERE token_hash = ?'),
	webLinked: db.prepare('SELECT 1 FROM web_sessions WHERE uuid = ? LIMIT 1'),
	countJoin: db.prepare('UPDATE users SET joins = joins + 1 WHERE uuid = ? RETURNING joins'),
	kvGet: db.prepare('SELECT v FROM kv WHERE k = ?'),
	kvSet: db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v'),
};

// ---------- in-memory state ----------
const challenges = new Map(); // serverId -> expires
const sessions = new Map(); // token -> session
const sse = new Set();
let release = { version: null, url: null, page: `https://github.com/${REPO}/releases/latest` };
try {
	release = { ...release, ...JSON.parse(q.kvGet.get('release')?.v || '{}') };
} catch {}

function onlineSessions() {
	const now = Date.now();
	return [...sessions.values()].filter((s) => now - s.lastSeen < ONLINE_MS);
}

// ---------- helpers ----------
function send(res, code, body, headers = {}) {
	const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
	res.writeHead(code, {
		'Content-Type': typeof body === 'object' && !Buffer.isBuffer(body) ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
		'Cache-Control': 'no-store',
		...headers,
	});
	res.end(data);
}

async function readJson(req, limit = 2_000_000) {
	return new Promise((resolve, reject) => {
		let size = 0;
		const chunks = [];
		req.on('data', (c) => {
			size += c.length;
			if (size > limit) {
				reject(new Error('too large'));
				req.destroy();
			} else chunks.push(c);
		});
		req.on('end', () => {
			try {
				resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
			} catch (e) {
				reject(e);
			}
		});
		req.on('error', reject);
	});
}

function session(req) {
	const h = req.headers.authorization || '';
	const t = h.startsWith('Bearer ') ? h.slice(7) : '';
	return sessions.get(t) || null;
}

function str(v, max) {
	return typeof v === 'string' ? v.slice(0, max) : null;
}

function cleanWorld(w) {
	w = str(w, 40);
	if (!w) return null;
	w = w.replace(/[^A-Za-zА-Яа-яЁё #0-9]/g, '').replace(/\s+/g, ' ').trim();
	return w || null;
}

/** The PepeLand tab header has a line like "Мир: Ресурсы #2". */
function worldFromHeader(h) {
	for (const line of h.split('\n')) {
		const i = line.indexOf('Мир:');
		if (i >= 0) {
			const w = cleanWorld(line.slice(i + 4));
			if (w) return w;
		}
	}
	return null;
}

let telegram = { onMessage() {}, notifyOwner() {} };
function broadcast(event, data) {
	if (event === 'msg' && accessMode === 'open') telegram.onMessage(data);
	const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
	for (const res of sse) res.write(payload);
}

function rowToMsg(r) {
	return { id: r.id, ts: r.ts, ch: r.ch, world: r.world, sender: r.sender, text: r.text, json: r.json, skin: r.skin || null };
}

// ---------- auth ----------
async function verifyMojang(name, serverId) {
	if (DEV_AUTH) return { id: crypto.createHash('md5').update(name).digest('hex'), name };
	const url = `https://sessionserver.mojang.com/session/minecraft/hasJoined?username=${encodeURIComponent(name)}&serverId=${encodeURIComponent(serverId)}`;
	const res = await fetch(url);
	if (res.status !== 200) return null;
	return res.json();
}

function dashed(id) {
	const h = id.replace(/-/g, '');
	return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// ---------- ingest ----------
// A server line without the player-message marker is shown only when enough of
// the mod users in that world got it too: at least two, and at least half of
// them. A line only one person sees is most likely meant for that person alone.
function quorum(reporters, world) {
	if (reporters < 2) return false;
	const now = Date.now();
	const inWorld = new Set();
	for (const s of sessions.values()) if (now - s.lastSeen < ONLINE_MS && s.world === world) inWorld.add(s.uuid);
	return reporters >= Math.ceil(inWorld.size / 2);
}

function ingest(s, body) {
	const now = Date.now();
	const st = userStatus(s.uuid);
	if (st === 'blocked') return 0; // silently ignored
	const suspect = st === 'suspect';
	const clientNow = typeof body.now === 'number' ? body.now : now;
	const msgs = Array.isArray(body.msgs) ? body.msgs.slice(0, 300) : [];
	let accepted = 0;
	db.exec('BEGIN');
	try {
		for (const m of msgs) {
			const text = str(m.text, 4000);
			if (!text) continue;
			let json = str(m.json, 200_000);
			const world = cleanWorld(m.world) || s.world;
			const c = classify(text, json, world);
			if (!c) continue;
			if (chatLogin(c, text, s)) continue;
			for (const [name, url] of skinsFromJson(json)) q.upsertSkin.run(name.toLowerCase(), name, url, now);
			json = slimJson(json);
			const age = Math.min(Math.max(clientNow - (typeof m.t === 'number' ? m.t : clientNow), 0), 300_000);
			const ts = now - age;

			const prev = q.findByKey.get(c.key);
			const window = c.key.startsWith('m:') ? 3_600_000 : 30_000;
			const hash = contentHash(text);
			if (prev && Math.abs(prev.ts - ts) < window) {
				q.addReporter.run(prev.id, s.uuid, hash);
				q.addVariant.run(prev.id, hash, text, json);
				const n = q.countReporters.get(prev.id).n;
				const visible = prev.visible || (c.publicNow && !suspect) || quorum(n, c.world) ? 1 : 0;
				// Show the version most reporters agree on.
				const votes = q.variantVotes.all(prev.id);
				const best = votes[0];
				if (best && (votes.length < 2 || best.n > votes[1].n) && best.hash !== contentHash(prev.text)) {
					q.replaceJson.run(best.json, best.text, prev.world, prev.id);
				} else if (c.ch === 'global' && c.hasWorldPrefix && hash === contentHash(prev.text) && !/^\s*\[Мир:/.test(prev.text)) {
					// Prefer the version that shows which world a global message came from.
					q.replaceJson.run(json, text, c.world, prev.id);
				}
				if (n !== prev.reporters || visible !== prev.visible) q.updateReporters.run(n, visible, prev.id);
				if (visible && !prev.visible) broadcast('msg', rowToMsg(q.getMsg.get(prev.id)));
				continue;
			}
			const visible = c.publicNow && !suspect ? 1 : 0;
			const r = q.insertMsg.run(ts, c.ch, c.world, c.sender, c.senderUuid, text, text.toLowerCase(), json, c.key, visible);
			const id = Number(r.lastInsertRowid);
			q.addReporter.run(id, s.uuid, hash);
			q.addVariant.run(id, hash, text, json);
			if (c.key.startsWith('m:')) q.setExpected.run(expectedWitnesses(s, c), id);
			if (c.world && c.ch !== 'global') q.upsertWorld.run(c.world, now, now);
			accepted++;
			if (visible) broadcast('msg', rowToMsg(q.getMsg.get(id)));
		}
		q.touchUser.run(now, accepted, s.uuid);
		db.exec('COMMIT');
	} catch (e) {
		db.exec('ROLLBACK');
		throw e;
	}
	return accepted;
}

// ---------- trust: cross-checking reporters ----------
// Every player message has a server id, so reports of the same message from
// different mod users can be compared. Agreeing with the others builds trust;
// sending a different text, or messages nobody else who should have seen them
// saw, costs trust. Low trust hides a user's unconfirmed messages, very low
// trust ignores the user completely. An admin can override the status.
function contentHash(text) {
	const t = text.replace(/\uFFFC/g, '').replace(/^\s*\[Мир: [^\]]*\]\s*/, '').replace(/\s+/g, ' ').trim();
	return crypto.createHash('sha1').update(t).digest('hex').slice(0, 16);
}

function userStatus(uuid) {
	return q.trustGet.get(uuid)?.status || 'ok';
}

/** How many other mod users were in a position to see this message. */
function expectedWitnesses(s, c) {
	const now = Date.now();
	const others = new Set();
	for (const o of sessions.values()) {
		if (o.uuid === s.uuid || now - o.lastSeen > ONLINE_MS || userStatus(o.uuid) === 'blocked') continue;
		if (c.ch === 'global' || (o.world && o.world === c.world)) others.add(o.uuid);
	}
	return others.size;
}

function reevaluate(uuid) {
	const t = q.trustGet.get(uuid);
	if (!t || t.status_manual) return;
	const bad = t.mismatch * 2 + t.unconfirmed;
	const good = t.agree;
	let status = 'ok';
	if (bad >= 20 && bad > good * 3) status = 'blocked';
	else if (bad >= 6 && bad > good) status = 'suspect';
	if (status !== t.status) {
		q.setStatus.run(status, 0, uuid);
		q.setSoloVisible.run(status === 'ok' ? 1 : 0, uuid);
		log(`trust: ${uuid} -> ${status} (agree ${t.agree}, mismatch ${t.mismatch}, unconfirmed ${t.unconfirmed})`);
	}
}

// A minute after a message arrives, compare what everybody reported.
setInterval(() => {
	const rows = q.toCheck.all(Date.now() - 60_000);
	if (!rows.length) return;
	const touched = new Set();
	db.exec('BEGIN');
	try {
		for (const m of rows) {
			const reps = q.reportersOf.all(m.id);
			const expected = q.expectedOf.get(m.id).expected;
			if (reps.length === 1) {
				if (expected >= 1) {
					q.trustAdd.run(0, 0, 1, reps[0].uuid);
					touched.add(reps[0].uuid);
				}
			} else {
				const counts = new Map();
				for (const r of reps) counts.set(r.hash, (counts.get(r.hash) || 0) + 1);
				const top = Math.max(...counts.values());
				const winners = [...counts].filter(([, n]) => n === top);
				const majority = winners.length === 1 ? winners[0][0] : null;
				for (const r of reps) {
					if (!majority) continue; // a tie proves nothing
					if (r.hash === majority) q.trustAdd.run(1, 0, 0, r.uuid);
					else q.trustAdd.run(0, 1, 0, r.uuid);
					touched.add(r.uuid);
				}
			}
			q.markChecked.run(m.id);
		}
		db.exec('COMMIT');
	} catch (e) {
		db.exec('ROLLBACK');
		log('trust check failed:', e.message);
		return;
	}
	for (const u of touched) reevaluate(u);
}, 30_000);

// ---------- website login with a Minecraft account ----------
// The site hands out a one-time code bound to a nickname; the player confirms it in
// game with the mod's client command /pepechat login CODE. The mod session is
// Mojang-verified, so only the owner of that account can confirm it.
const LOGIN_TTL = 5 * 60_000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const pendingLogins = new Map(); // nonce -> { code, name_lc, expires, done: {uuid,name} }

function cookies(req) {
	const out = {};
	for (const part of (req.headers.cookie || '').split(';')) {
		const i = part.indexOf('=');
		if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
	}
	return out;
}
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const SECURE = process.env.INSECURE_COOKIES === '1' ? '' : '; Secure';

function webSession(req) {
	const t = cookies(req).pc_session;
	if (!t) return null;
	const h = sha(t);
	const row = q.webGet.get(h);
	if (row) q.webTouch.run(Date.now(), h);
	return row || null;
}

function pendingFor(req) {
	const n = cookies(req).pc_pending;
	const p = n && pendingLogins.get(n);
	if (!p || p.expires < Date.now()) return null;
	return { code: 'PC-' + p.code, chatCode: p.chatCode, worlds: watchedWorlds(), name: p.name, expires: p.expires };
}

// Login without the mod: the player writes a random, natural-looking phrase in a chat that someone
// with the mod sees, and that mod reports it. The line is not stored. Admin accounts can't log in this way.
const PHRASE = {
	open: ['ребят', 'народ', 'слушайте', 'кстати', 'хм', 'эй', 'люди', 'так', 'ну что', 'вопрос', 'парни', 'короче'],
	ask: ['кто-нибудь видел', 'никто не видел', 'где можно найти', 'кто-нибудь находил', 'кто встречал', 'кто может показать', 'кто-нибудь продаёт', 'кто знает где искать'],
	obj: ['розовую овцу', 'синего аксолотля', 'говорящего жителя', 'зелёную ламу', 'старого крипера', 'маленького зомби в шлеме', 'белую лису', 'грустного слизня',
		'летучую мышь в кепке', 'золотую черепаху', 'рыжую кошку', 'пчелу с цветком', 'сломанный портал', 'забытый сундук', 'кривую башню', 'заброшенную шахту',
		'огромный гриб', 'светящийся кактус', 'деревню без жителей', 'фиолетового паука', 'снежного голема в тыкве', 'панду с бамбуком', 'ведьму на лодке', 'лошадь в броне'],
	place: ['у спавна', 'возле рынка', 'за лесом', 'у реки', 'в пустыне', 'на болоте', 'около моста', 'в горах', 'у старой фермы', 'в джунглях', 'под мостом',
		'на краю карты', 'возле озера', 'у маяка', 'в снегах', 'около деревни'],
};
const pick = (a) => a[crypto.randomInt(a.length)];
const normPhrase = (t) => t.toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/g, ' ').trim();
function chatPhrase() {
	for (;;) {
		const p = `${pick(PHRASE.open)}, ${pick(PHRASE.ask)} ${pick(PHRASE.obj)} ${pick(PHRASE.place)}?`;
		const n = normPhrase(p);
		if (![...pendingLogins.values()].some((x) => x.chatNorm === n)) return p;
	}
}
/** @returns true when the line was a login phrase (then it must not be stored). */
function chatLogin(c, text, reporter) {
	if (!c.sender || !c.senderUuid || (c.ch !== 'local' && c.ch !== 'global')) return false;
	const i = text.indexOf(c.sender + ': ');
	if (i < 0) return false;
	const said = normPhrase(text.slice(i + c.sender.length + 2));
	const lc = c.sender.toLowerCase();
	const now = Date.now();
	for (const p of pendingLogins.values()) {
		if (p.chatNorm !== said || p.name_lc !== lc || p.expires < now) continue;
		if (!p.done && !ADMIN_UUIDS.has(c.senderUuid.toLowerCase())) {
			const st = userStatus(reporter.uuid);
			if (st !== 'suspect' && st !== 'blocked') {
				p.done = { uuid: c.senderUuid.toLowerCase(), name: c.sender, proven: true };
				log(`chat login: ${c.sender} (seen by ${reporter.name})`);
			}
		}
		return true;
	}
	return false;
}

/** Worlds where someone with the mod is right now, most mod users first. */
function watchedWorlds() {
	const now = Date.now();
	const n = new Map();
	for (const s of sessions.values()) {
		if (!s.world || now - s.lastSeen > ONLINE_MS || userStatus(s.uuid) === 'blocked') continue;
		n.set(s.world, (n.get(s.world) || 0) + 1);
	}
	return [...n].sort((a, b) => b[1] - a[1]).map(([w]) => w);
}

function confirmLogin(code, uuid, name) {
	const now = Date.now();
	for (const p of pendingLogins.values()) {
		if (p.code === code && !p.done && p.expires >= now && p.name_lc === name.toLowerCase()) {
			p.done = { uuid, name };
			return true;
		}
	}
	return false;
}

function isAdmin(req) {
	const w = webSession(req);
	if (w && ADMIN_UUIDS.has(w.uuid.toLowerCase())) return true;
	const h = req.headers.authorization || '';
	return !!(
		ADMIN_TOKEN &&
		h.startsWith('Bearer ') &&
		h.length - 7 === ADMIN_TOKEN.length &&
		crypto.timingSafeEqual(Buffer.from(h.slice(7)), Buffer.from(ADMIN_TOKEN))
	);
}

// ---------- who may read the chat ----------
// open: everyone, public API included. players: only logged-in accounts the site knows
// played on the server. closed: nobody but admins. New messages are recorded in every mode.
const ACCESS_MODES = ['open', 'players', 'closed'];
const CLOSED_TEXT = 'Сайт на рассмотрении у администрации, подождите пожалуйста';
let accessMode = ACCESS_MODES.includes(q.kvGet.get('access_mode')?.v) ? q.kvGet.get('access_mode').v : 'closed';
// While the site is not open the mod only sends: no other worlds' chats, no mod count, no site hints.
const feedOpen = () => accessMode === 'open';
const CLOSED_STAFF = 'Если вы представитель администрации и надо включить сайт именно для вас, напишите мне.';
const SEEN_AGREE = 3; // reports of this mod user that other players' mods confirmed
const seenCache = new Map(); // uuid -> { ok, at }

/** True only with real proof that this account played on the server. */
function seenOnServer(uuid, name) {
	uuid = uuid.toLowerCase();
	if (ADMIN_UUIDS.has(uuid)) return true;
	const now = Date.now();
	const c = seenCache.get(uuid);
	if (c && now - c.at < (c.ok ? 3600_000 : 60_000)) return c.ok;
	const u = q.trustGet.get(uuid);
	let ok = false;
	if (u?.status !== 'blocked' && u?.status !== 'suspect') {
		ok = !!(u && (u.status === 'trusted' || u.agree >= SEEN_AGREE)) || !!q.witnessed.get(name, uuid);
	}
	seenCache.set(uuid, { ok, at: now });
	return ok;
}

/** { ok, reason: 'closed' | 'login' | 'notseen' } */
function readAccess(req) {
	if (accessMode === 'open' || isAdmin(req)) return { ok: true };
	if (accessMode === 'closed') return { ok: false, reason: 'closed' };
	const w = webSession(req);
	if (!w) return { ok: false, reason: 'login' };
	if (userStatus(w.uuid) === 'blocked') return { ok: false, reason: 'notseen' };
	if (!w.proven && !seenOnServer(w.uuid, w.name)) return { ok: false, reason: 'notseen' };
	return { ok: true };
}

// everything that shows chat, players or stats
const GATED = new Set(['/api/messages', '/api/top', '/api/stats', '/api/online', '/api/status', '/api/stream', '/api/export', '/api/me/stats', '/api/me/history']);

const closedPage = (text) => `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>PepeChat</title><link rel="icon" href="/assets/icon.png"><link rel="stylesheet" href="/style.css">
<style>body{display:flex;align-items:center;justify-content:center;min-height:100vh;padding:16px;text-align:center}
.closed-box{max-width:640px}.closed-box p{margin-top:calc(8 * var(--px));color:#fff;text-shadow:var(--px) var(--px) 0 #3f3f3f;font-size:calc(10 * var(--px));line-height:1.4}</style>
</head><body><div class="closed-box"><h1 class="mc-title">PepeChat</h1><p>${text}</p></div></body></html>`;

function range(url) {
	const to = Math.min(+url.searchParams.get('to') || Date.now(), Date.now());
	const from = Math.max(+url.searchParams.get('from') || to - 7 * 86400_000, to - 62 * 86400_000);
	return [from, to];
}

setInterval(() => {
	const now = Date.now();
	for (const [k, p] of pendingLogins) if (p.expires < now - 60_000) pendingLogins.delete(k);
}, 60_000);

// ---------- online history ----------
// Open intervals are extended while observations keep coming; a gap longer than
// HIST_GAP starts a new interval, so periods nobody watched stay visibly empty.
//
// Mods from 1.0.7 on send the names in the tab list within a second of any change ("exact"
// reports). One such mod per world leads: a player missing from its list has left, and their
// interval is closed at once. Older mods send a list every 15 s; those only extend intervals,
// and are ignored while a world has a leader.
const HIST_GAP = 75_000;
const HIST_EVERY = 10_000;
const LEAD_MS = 25_000; // a leader silent for this long is replaced
const openCov = new Map(); // world -> { id, end }
const openPres = new Map(); // world -> Map(name_lc -> { id, end, name })
const lastSaved = new Map(); // world -> ts of the last write of its open intervals
const leaders = new Map(); // world -> { s, at }

function leaderOf(world, now) {
	const l = leaders.get(world);
	if (l && (now - l.at > LEAD_MS || l.s.world !== world || userStatus(l.s.uuid) === 'suspect' || userStatus(l.s.uuid) === 'blocked')) {
		leaders.delete(world);
		return null;
	}
	return l || null;
}

function saveOpen(world, now) {
	const c = openCov.get(world);
	if (c) q.covExtend.run(c.end, c.id);
	for (const o of openPres.get(world)?.values() || []) q.presExtend.run(o.end, o.name, o.id);
	lastSaved.set(world, now);
}

function observe(s, world, names, exact, now) {
	const lead = leaderOf(world, now);
	if (exact && userStatus(s.uuid) === 'suspect') exact = false;
	if (lead && lead.s !== s) return;
	if (!exact && now - (lastSaved.get(world) || 0) < HIST_EVERY) return;
	if (exact) leaders.set(world, { s, at: now });
	if (!openPres.has(world)) openPres.set(world, new Map());
	const open = openPres.get(world);
	db.exec('BEGIN');
	try {
		const c = openCov.get(world);
		if (c && now - c.end <= HIST_GAP) c.end = now;
		else openCov.set(world, { id: Number(q.covInsert.run(world, now, now).lastInsertRowid), end: now });
		const here = new Set();
		for (const name of names) {
			const lc = name.toLowerCase();
			here.add(lc);
			const o = open.get(lc);
			if (o && now - o.end <= HIST_GAP) {
				o.end = now;
				o.name = name;
			} else {
				if (o) q.presExtend.run(o.end, o.name, o.id);
				open.set(lc, { id: Number(q.presInsert.run(name, lc, world, now, now).lastInsertRowid), end: now, name });
			}
		}
		if (exact) {
			for (const [lc, o] of open) {
				if (here.has(lc)) continue;
				// the same leader was watching all along, so they were here until this very change
				if (lead) o.end = now;
				q.presExtend.run(o.end, o.name, o.id);
				open.delete(lc);
			}
		}
		if (now - (lastSaved.get(world) || 0) >= HIST_EVERY) saveOpen(world, now);
		db.exec('COMMIT');
	} catch (e) {
		db.exec('ROLLBACK');
		// ids created in this transaction are gone: start over with fresh intervals
		openPres.delete(world);
		openCov.delete(world);
		throw e;
	}
}

/** The leader left the server: everybody was still there up to this moment. */
function leaderGone(s, now) {
	const l = s.world && leaderOf(s.world, now);
	if (!l || l.s !== s) return;
	leaders.delete(s.world);
	const c = openCov.get(s.world);
	if (c) c.end = now;
	for (const o of openPres.get(s.world)?.values() || []) o.end = now;
	saveOpen(s.world, now);
}
setInterval(() => {
	const cut = Date.now() - HIST_GAP;
	for (const [world, open] of openPres) {
		for (const [lc, o] of open) {
			if (o.end >= cut) continue;
			q.presExtend.run(o.end, o.name, o.id);
			open.delete(lc);
		}
	}
	for (const [world, c] of openCov) {
		if (c.end >= cut) continue;
		q.covExtend.run(c.end, c.id);
		openCov.delete(world);
	}
}, 60_000);

function history(name, from, to) {
	const lc = name.toLowerCase();
	return {
		name: q.presLast.get(lc)?.name || name,
		from,
		to,
		presence: q.presRange.all(lc, from, to).map((r) => ({ world: r.world, start: r.start, end: r.end })),
		coverage: q.covRange.all(from, to).map((r) => ({ world: r.world, start: r.start, end: r.end })),
		worlds: q.allWorlds.all().map((w) => ({ name: w.name, first_seen: w.first_seen })),
	};
}

/** Who was where at one moment, with the joins and leaves around it (admins only). */
const AROUND = 10 * 60_000;
function onlineAt(at) {
	const now = Date.now();
	at = Math.min(at, now);
	const slack = now - at < 20_000 ? 20_000 : 0; // open intervals are written every few seconds
	const cov = q.covRange.all(at - AROUND, at + AROUND);
	const watched = new Set(cov.filter((c) => c.start <= at && at <= c.end + slack).map((c) => c.world));
	const byWorld = new Map();
	for (const r of q.presAt.all(at - slack, at)) {
		if (!byWorld.has(r.world)) byWorld.set(r.world, new Map());
		byWorld.get(r.world).set(r.name, r.start);
	}
	// everybody "appears" when recording starts and "vanishes" when it stops: those are not real events
	const real = (e) => cov.some((c) => c.world === e.world && c.start + 3000 < e.ts && e.ts < c.end - 3000);
	const events = q.presEvents.all({ a: at - AROUND, b: at + AROUND }).filter(real);
	return {
		at,
		worlds: q.allWorlds.all().map((w) => ({
			name: w.name,
			watched: watched.has(w.name),
			players: [...(byWorld.get(w.name) || [])].map(([name, since]) => ({ name, since })).sort((a, b) => a.name.localeCompare(b.name)),
		})),
		events: events.slice(-1000),
	};
}

// Online per hour and records for every world, counts only. Hours watched for less than
// five minutes are null: nobody knows how many players were there.
const HOUR = 3600_000;
let onlineCache = { at: 0, data: null }; // data: a promise, so simultaneous requests share one calculation
function onlineStats() {
	if (!onlineCache.data || Date.now() - onlineCache.at > 10 * 60_000) {
		const data = countOnline();
		onlineCache = { at: Date.now(), data };
		data.catch(() => (onlineCache = { at: 0, data: null }));
	}
	return onlineCache.data;
}
async function countOnline() {
	const now = Date.now();
	const first = q.covFirst.get().t ?? now;
	const start = Math.max(Math.floor(first / HOUR), Math.floor(now / HOUR) - 60 * 24) * HOUR;
	const n = Math.floor(now / HOUR) - start / HOUR + 1;
	const spread = (bins, a, b) => {
		for (let t = Math.max(a, start); t < b; ) {
			const i = Math.floor((t - start) / HOUR);
			const e = Math.min(b, start + (i + 1) * HOUR);
			bins[i] += e - t;
			t = e;
		}
	};
	const worlds = [];
	for (const { name } of q.allWorlds.all()) {
		await new Promise((r) => setImmediate(r)); // let other requests in between worlds
		const cov = new Float64Array(n + 1), ms = new Float64Array(n + 1), max = new Int32Array(n + 1);
		let watched = 0, played = 0;
		for (const c of q.covWorld.all(name)) {
			watched += c.end - c.start;
			spread(cov, c.start, c.end);
		}
		if (!watched) continue;
		const starts = [], ends = [];
		for (const r of q.presWorld.all(name)) {
			played += r.end - r.start;
			spread(ms, r.start, r.end);
			starts.push(r.start);
			ends.push(r.end);
		}
		ends.sort((a, b) => a - b); // starts come sorted from the query
		let cur = 0, peak = { n: 0, ts: null };
		for (let i = 0, j = 0; i < starts.length; i++) {
			while (j < ends.length && ends[j] <= starts[i]) {
				cur--;
				j++;
			}
			cur++;
			if (cur > peak.n) peak = { n: cur, ts: starts[i] };
			const h = Math.floor((starts[i] - start) / HOUR);
			if (h >= 0 && cur > max[h]) max[h] = cur;
		}
		const avg = [], top = [];
		for (let i = 0; i < n; i++) {
			const known = cov[i] >= 5 * 60_000;
			const a = known ? ms[i] / cov[i] : null;
			avg.push(known ? Math.round(a * 10) / 10 : null);
			top.push(known ? Math.max(max[i], Math.ceil(a - 0.05)) : null);
		}
		worlds.push({ name, hours: Math.round(watched / HOUR * 10) / 10, avg: Math.round((played / watched) * 10) / 10, peak, hourly: avg, hourlyMax: top });
	}
	return { start, step: HOUR, worlds };
}

// ---------- status ----------
function buildStatus() {
	const online = onlineSessions().filter((s) => userStatus(s.uuid) !== 'blocked');
	const tracked = new Map(); // world -> freshest session
	const mods = new Map(); // world -> Set(uuid)
	for (const s of online) {
		if (!s.world) continue;
		if (!mods.has(s.world)) mods.set(s.world, new Set());
		mods.get(s.world).add(s.uuid);
		const cur = tracked.get(s.world);
		if (!cur || (s.playersAt || 0) > (cur.playersAt || 0)) tracked.set(s.world, s);
	}
	const worlds = q.allWorlds.all().map((w) => {
		const s = tracked.get(w.name);
		return {
			name: w.name,
			tracked: !!s,
			mods: mods.get(w.name)?.size || 0,
			players: s ? s.players || [] : [],
		};
	});
	return {
		modUsers: q.countUsers.get().n,
		modOnline: new Set(online.map((s) => s.uuid)).size,
		viewers: new Set([...sse].map((r) => r.viewer)).size,
		globalTracked: online.length > 0,
		worlds,
		release: { version: release.version },
		emoji: emoji.json().version,
	};
}

// "Nobody with the mod is here any more" / "someone is back" markers in the chat.
// The time of a stop is the last moment the world was actually watched.
const TRACK_KEY = '#global';
let trackState = {};
try {
	trackState = JSON.parse(q.kvGet.get('track')?.v || '{}'); // key -> { on, last }
} catch {}
function trackEvent(key, on, ts) {
	const world = key === TRACK_KEY ? null : key;
	const r = q.insertMsg.run(ts, 'track', world, null, null, on ? 'start' : 'stop', on ? 'start' : 'stop', null, 'track:' + key + ':' + ts, 1);
	broadcast('msg', rowToMsg(q.getMsg.get(Number(r.lastInsertRowid))));
}
const STARTED = Date.now();
function updateTracking(status) {
	const now = Date.now();
	// sessions live in memory: give the mods a minute to log in again after a restart
	if (now - STARTED < 60_000) return;
	const current = { [TRACK_KEY]: status.globalTracked };
	for (const w of status.worlds) current[w.name] = w.tracked;
	let changed = false;
	for (const [key, on] of Object.entries(current)) {
		const prev = trackState[key];
		if (on) {
			if (!prev || !prev.on) {
				trackEvent(key, true, now);
				changed = true;
			}
			trackState[key] = { on: true, last: now };
		} else if (prev && prev.on) {
			trackEvent(key, false, prev.last);
			trackState[key] = { on: false, last: prev.last };
			changed = true;
		}
	}
	// persist the last-seen time now and then, so a restart still dates the stop right
	if (changed || now - (trackState._saved || 0) > 30_000) {
		trackState._saved = now;
		q.kvSet.run('track', JSON.stringify(trackState));
	}
}

let lastStatusJson = '';
setInterval(() => {
	const status = buildStatus();
	updateTracking(status);
	const st = JSON.stringify(status);
	if (st !== lastStatusJson) {
		lastStatusJson = st;
		broadcast('status', JSON.parse(st));
	}
	for (const res of sse) res.write(': ping\n\n');
	const now = Date.now();
	for (const [k, exp] of challenges) if (exp < now) challenges.delete(k);
	for (const [k, s] of sessions) if (now - s.lastSeen > 6 * 3600_000) sessions.delete(k);
}, 5000);

// ---------- messages query ----------
// Search language:
//   words            all must appear            -word   must not appear
//   "a phrase"       exact phrase               /re/    regular expression (case-insensitive)
//   from:Nick        sender (repeat for OR)     world:"Ресурсы #2"  world (repeat for OR)
//   in:global|local|system                      after:2026-12-01  before:2026-12-02
function parseSearch(qs) {
	const out = { words: [], not: [], regex: [], from: [], world: [], ch: [], after: null, before: null };
	const re = /(-)?(?:(\w+):)?(?:"([^"]*)"|\/((?:\\.|[^/])+)\/|(\S+))/g;
	let m;
	while ((m = re.exec(qs))) {
		const [, neg, key, quoted, rx, bare] = m;
		const val = quoted ?? rx ?? bare ?? '';
		if (rx !== undefined && !key) {
			out.regex.push(rx);
			continue;
		}
		const k = (key || '').toLowerCase();
		if (k === 'from' || k === 'nick' || k === 'ник') out.from.push(val);
		else if (k === 'world' || k === 'мир') out.world.push(val);
		else if (k === 'in' || k === 'chat' || k === 'чат') out.ch.push(...val.toLowerCase().split('|').map((x) => ({ g: 'global', 'глобальный': 'global', l: 'local', 'локальный': 'local', s: 'system', 'система': 'system' })[x] || x));
		else if (k === 'after' || k === 'since' || k === 'после') out.after = Date.parse(val) || null;
		else if (k === 'before' || k === 'until' || k === 'до') out.before = Date.parse(val) ? Date.parse(val) + 86400_000 : null;
		else if (val) (neg ? out.not : out.words).push(key && rx === undefined && quoted === undefined ? key + ':' + val : val);
	}
	return out;
}

const DANGEROUS_RE = /\([^)]*[+*][^)]*\)\s*[+*{]|\\\d/;
function regexOk(r) {
	if (r.length > 150 || DANGEROUS_RE.test(r)) return false;
	try {
		new RegExp(r, 'iu');
		return true;
	} catch {
		return false;
	}
}

function likeArg(w) {
	return '%' + w.toLowerCase().replace(/[\\%_]/g, (c) => '\\' + c) + '%';
}

function queryMessages(params, admin) {
	const where = [];
	const args = [];
	if (!(admin && params.get('hidden') === '1')) where.push('m.visible = 1');
	if (params.get('joins') !== '1') where.push("m.ch != 'join'");
	const before = parseInt(params.get('before') || '', 10);
	if (before > 0) {
		where.push('m.id < ?');
		args.push(before);
	}
	const after = parseInt(params.get('after') || '', 10);
	if (after >= 0) {
		where.push('m.id > ?');
		args.push(after);
	}
	const f = (params.get('f') || '').split(',').filter(Boolean);
	if (f.length) {
		const parts = [];
		if (f.includes('g')) parts.push("(m.ch IN ('global', 'join') OR (m.ch IN ('track', 'system') AND m.world IS NULL))");
		const ws = f.filter((x) => x.startsWith('w:')).map((x) => x.slice(2));
		if (ws.length) {
			parts.push(`(m.ch != 'global' AND m.world IN (${ws.map(() => '?').join(',')}))`);
			args.push(...ws);
		}
		where.push(parts.length ? '(' + parts.join(' OR ') + ')' : '0');
	}
	const s = parseSearch((params.get('q') || '').slice(0, 300));
	if ((params.get('q') || '').trim()) where.push("m.ch != 'track'");
	for (const w of s.words) {
		where.push("m.text_lc LIKE ? ESCAPE '\\'");
		args.push(likeArg(w));
	}
	for (const w of s.not) {
		where.push("m.text_lc NOT LIKE ? ESCAPE '\\'");
		args.push(likeArg(w));
	}
	for (const r of s.regex) {
		if (!regexOk(r)) return { error: 'Неверное или слишком сложное регулярное выражение: /' + r + '/' };
		where.push('m.text REGEXP ?');
		args.push(r);
	}
	if (s.from.length) {
		where.push(`(${s.from.map(() => 'm.sender = ? COLLATE NOCASE').join(' OR ')})`);
		args.push(...s.from);
	}
	if (s.world.length) {
		where.push(`(${s.world.map(() => 'm.world = ? COLLATE NOCASE').join(' OR ')})`);
		args.push(...s.world);
	}
	if (s.ch.length) {
		where.push(`m.ch IN (${s.ch.map(() => '?').join(',')})`);
		args.push(...s.ch);
	}
	if (s.after) {
		where.push('m.ts >= ?');
		args.push(s.after);
	}
	if (s.before) {
		where.push('m.ts < ?');
		args.push(s.before);
	}
	const limit = Math.min(Math.max(parseInt(params.get('limit') || '100', 10) || 100, 1), 300);
	const order = after >= 0 ? 'ASC' : 'DESC';
	const rows = db
		.prepare(
			`SELECT m.id, m.ts, m.ch, m.world, m.sender, m.text, m.json, m.visible, s.url AS skin
			 FROM messages m LEFT JOIN skins s ON s.name_lc = lower(m.sender)
			 ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY m.id ${order} LIMIT ?`,
		)
		.all(...args, limit);
	return { messages: rows.map((r) => ({ ...rowToMsg(r), ...(r.visible ? {} : { hidden: true }) })) };
}

// ---------- public export ----------
const PUBLIC_API = new Set(['/api/changelog', '/api/messages', '/api/status', '/api/stats', '/api/online', '/api/top', '/api/version', '/api/emoji', '/api/stream', '/api/export']);
const EXPORT_TYPES = {
	jsonl: 'application/x-ndjson; charset=utf-8',
	json: 'application/json; charset=utf-8',
	txt: 'text/plain; charset=utf-8',
	csv: 'text/csv; charset=utf-8',
};

/** Streams the whole (filtered) history in pages, oldest first. */
async function exportHistory(params, res) {
	const format = EXPORT_TYPES[params.get('format')] ? params.get('format') : 'jsonl';
	const withJson = params.get('json') === '1';
	const from = Date.parse(params.get('from') || '') || 0;
	const to = Date.parse(params.get('to') || '') || 0;
	const max = Math.min(parseInt(params.get('max') || '0', 10) || Infinity, 5_000_000);
	const base = new URLSearchParams();
	for (const k of ['f', 'q']) if (params.get(k)) base.set(k, params.get(k));
	const extra = [];
	if (from) extra.push('after:' + new Date(from).toISOString().slice(0, 10));
	if (to) extra.push('before:' + new Date(to).toISOString().slice(0, 10));
	if (extra.length) base.set('q', ((base.get('q') || '') + ' ' + extra.join(' ')).trim());

	const first = queryMessages(new URLSearchParams({ ...Object.fromEntries(base), after: '0', limit: '1' }), false);
	if (first.error) return send(res, 400, first);
	const stamp = new Date().toISOString().slice(0, 10);
	res.writeHead(200, {
		'Content-Type': EXPORT_TYPES[format],
		'Content-Disposition': `attachment; filename="pepechat-${stamp}.${format}"`,
		'Cache-Control': 'no-store',
		'Access-Control-Allow-Origin': '*',
	});
	const fmtTime = (ts) => new Date(ts + 3 * 3600_000).toISOString().replace('T', ' ').slice(0, 19); // MSK
	const csv = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
	if (format === 'csv') res.write('\uFEFFid,time_msk,ts,chat,world,sender,text\n');
	if (format === 'json') res.write('[');
	let cursor = 0, count = 0, firstItem = true;
	for (;;) {
		const page = queryMessages(new URLSearchParams({ ...Object.fromEntries(base), after: String(cursor), limit: '300' }), false).messages;
		if (!page.length) break;
		let chunk = '';
		for (const m of page) {
			if (m.ch === 'track' || count >= max) continue;
			if (m.ch === 'system' && params.get('system') !== '1') continue;
			count++;
			const item = { id: m.id, ts: m.ts, time: new Date(m.ts).toISOString(), chat: m.ch, world: m.world, sender: m.sender, text: m.text };
			if (withJson) item.json = m.json;
			if (format === 'jsonl') chunk += JSON.stringify(item) + '\n';
			else if (format === 'json') chunk += (firstItem ? '' : ',') + JSON.stringify(item);
			else if (format === 'csv') chunk += [m.id, fmtTime(m.ts), m.ts, m.ch, m.world, m.sender, m.text].map(csv).join(',') + '\n';
			else chunk += `[${fmtTime(m.ts)}] ${m.ch === 'global' ? '' : '[' + (m.world || '?') + '] '}${m.text}\n`;
			firstItem = false;
		}
		cursor = page[page.length - 1].id;
		if (chunk && !res.write(chunk)) await new Promise((r) => res.once('drain', r));
		if (count >= max || res.destroyed) break;
		await new Promise((r) => setImmediate(r)); // let other requests in between pages
	}
	if (format === 'json') res.write(']');
	res.end();
}

// ---------- tops & stats ----------
const PERIODS = { day: 86400_000, week: 7 * 86400_000, month: 30 * 86400_000 };

function top(params) {
	const where = ["visible = 1", "ch IN ('global','local')", 'sender IS NOT NULL'];
	const args = [];
	const chat = params.get('chat') || 'all';
	if (chat === 'g') where.push("ch = 'global'");
	else if (chat === 'local') where.push("ch = 'local'");
	else if (chat.startsWith('w:')) {
		where.push("ch = 'local' AND world = ?");
		args.push(chat.slice(2));
	} else if (chat.startsWith('from:')) {
		// global messages written from a given world
		where.push("ch = 'global' AND world = ?");
		args.push(chat.slice(5));
	}
	const period = PERIODS[params.get('period')];
	if (period) {
		where.push('ts >= ?');
		args.push(Date.now() - period);
	}
	const s = parseSearch((params.get('q') || '').slice(0, 200));
	for (const w of s.words) {
		where.push("text_lc LIKE ? ESCAPE '\\'");
		args.push(likeArg(w));
	}
	for (const r of s.regex) {
		if (!regexOk(r)) return { error: 'bad regex' };
		where.push('text REGEXP ?');
		args.push(r);
	}
	const rows = db
		.prepare(
			`SELECT t.sender, t.n, t.last, sk.url AS skin FROM (
				SELECT MAX(sender) AS sender, COUNT(*) AS n, MAX(ts) AS last FROM messages
				WHERE ${where.join(' AND ')} GROUP BY sender COLLATE NOCASE ORDER BY n DESC LIMIT 100
			) t LEFT JOIN skins sk ON sk.name_lc = lower(t.sender)`,
		)
		.all(...args);
	return { top: rows };
}

let statsCache = { at: 0, data: null };
function stats() {
	if (Date.now() - statsCache.at < 60_000) return statsCache.data;
	const now = Date.now();
	const dayAgo = now - 86400_000;
	// whole history, by Moscow days
	const first = db.prepare("SELECT MIN(ts) t FROM messages WHERE visible = 1 AND ch IN ('global', 'local')").get().t || now;
	const MSK = 3 * 3600_000;
	const dayStart = Math.floor((first + MSK) / 86400_000) * 86400_000 - MSK;
	const one = (sql, ...a) => db.prepare(sql).get(...a);
	const data = {
		totals: {
			messages: one("SELECT COUNT(*) n FROM messages WHERE visible = 1 AND ch IN ('global', 'local')").n,
			global: one("SELECT COUNT(*) n FROM messages WHERE visible = 1 AND ch = 'global'").n,
			local: one("SELECT COUNT(*) n FROM messages WHERE visible = 1 AND ch = 'local'").n,
			today: one("SELECT COUNT(*) n FROM messages WHERE visible = 1 AND ch IN ('global', 'local') AND ts >= ?", dayAgo).n,
			writers: one("SELECT COUNT(DISTINCT lower(sender)) n FROM messages WHERE visible = 1 AND sender IS NOT NULL").n,
			writersToday: one('SELECT COUNT(DISTINCT lower(sender)) n FROM messages WHERE visible = 1 AND sender IS NOT NULL AND ts >= ?', dayAgo).n,
			seenPlayers: one('SELECT COUNT(DISTINCT name_lc) n FROM presence').n,
			since: one('SELECT MIN(ts) t FROM messages').t,
		},
		// messages per day for the last 30 days, split by chat
		daily: db
			.prepare(
				`SELECT CAST((ts - ?) / 86400000 AS INTEGER) d, ch, COUNT(*) n FROM messages
				 WHERE visible = 1 AND ch IN ('global', 'local') AND ts >= ? GROUP BY d, ch`,
			)
			.all(dayStart, dayStart),
		dailyStart: dayStart,
		days: Math.floor((now - dayStart) / 86400_000) + 1,
		worlds: db
			.prepare(
				`SELECT world, ch, COUNT(*) n FROM messages WHERE visible = 1 AND ch IN ('global', 'local') AND world IS NOT NULL
				 GROUP BY world, ch ORDER BY n DESC`,
			)
			.all(),
		words: topWords(),
		rates: chatRates(),
	};
	statsCache = { at: now, data };
	return data;
}

// How much each chat writes per hour; only time when the world was being recorded counts.
// Per player and average online (player-hours from the tab list) are shown as extra context.
function chatRates() {
	const merge = (iv) => {
		iv.sort((a, b) => a[0] - b[0]);
		const out = [];
		for (const [s, e] of iv) {
			const l = out[out.length - 1];
			if (l && s <= l[1]) l[1] = Math.max(l[1], e);
			else out.push([s, e]);
		}
		return out;
	};
	const inside = (iv, t) => {
		let lo = 0, hi = iv.length - 1;
		while (lo <= hi) {
			const mid = (lo + hi) >> 1;
			if (t < iv[mid][0]) hi = mid - 1;
			else if (t > iv[mid][1] + 15_000) lo = mid + 1;
			else return true;
		}
		return false;
	};
	const dur = (iv) => iv.reduce((a, [s, e]) => a + (e - s), 0);
	const cov = db.prepare('SELECT world, start, "end" FROM coverage').all();
	const byWorld = new Map();
	for (const c of cov) {
		if (!byWorld.has(c.world)) byWorld.set(c.world, []);
		byWorld.get(c.world).push([c.start, c.end]);
	}
	const playerMs = new Map(db.prepare('SELECT world, SUM("end" - start) AS ms FROM presence GROUP BY world').all().map((r) => [r.world, r.ms]));
	const msgs = db.prepare("SELECT ts, ch, world FROM messages WHERE visible = 1 AND ch IN ('global', 'local')").all();
	const row = (name, watched, n, pms) => {
		const h = watched / 3600_000;
		return {
			name,
			hours: h,
			messages: n,
			perHour: h ? n / h : 0,
			perPlayerHour: pms ? n / (pms / 3600_000) : 0,
			avgOnline: watched ? pms / watched : 0,
		};
	};
	const out = [];
	const all = merge(cov.map((c) => [c.start, c.end]));
	let allPms = 0;
	for (const v of playerMs.values()) allPms += v;
	out.push({ ...row('global', dur(all), msgs.filter((m) => m.ch === 'global' && inside(all, m.ts)).length, allPms), global: true, total: msgs.filter((m) => m.ch === 'global').length });
	for (const w of q.allWorlds.all()) {
		const iv = merge(byWorld.get(w.name) || []);
		out.push({ ...row(w.name, dur(iv), msgs.filter((m) => m.ch === 'local' && m.world === w.name && inside(iv, m.ts)).length, playerMs.get(w.name) || 0), total: msgs.filter((m) => m.ch === 'local' && m.world === w.name).length });
	}
	return out;
}

const STOP = new Set('и в не на я что а с то ну как это у но по да так он мне же ты из за все там вот бы от к ли уже меня тут кто где его есть было если или до мы еще ещё просто только тоже нет вы они она для чем же лол'.split(' '));
function topWords() {
	const counts = new Map();
	const rows = db.prepare("SELECT sender, text FROM messages WHERE visible = 1 AND ch IN ('global', 'local')").all();
	for (const r of rows) {
		// only what the player typed: drop "[Мир: ...] [G] ... Nick: " (the author's nick isn't a word they wrote)
		const i = r.sender ? r.text.indexOf(r.sender + ': ') : -1;
		if (r.sender && i < 0) continue; // /me and other lines without "Nick: "
		const body = i >= 0 ? r.text.slice(i + r.sender.length + 2) : r.text;
		for (const w of body.toLowerCase().match(/[a-zа-яё0-9]{3,}/giu) || []) {
			if (STOP.has(w)) continue;
			counts.set(w, (counts.get(w) || 0) + 1);
		}
	}
	return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 40);
}

function hourly() {
	// all time, in 10-minute-of-day buckets placed on today's date; the browser folds them into
	// hours of its own timezone
	const base = Math.floor(Date.now() / 86400_000) * 86400_000;
	return db
		.prepare("SELECT (ts / 600000) % 144 AS b, COUNT(*) n FROM messages WHERE visible = 1 AND ch IN ('global', 'local') GROUP BY b")
		.all()
		.map((r) => ({ t: base + r.b * 600_000, n: r.n }));
}

// ---------- GitHub release ----------
// A release whose notes contain "[silent]" is a silent update: the site offers it for download,
// but mods are only told about the newest release that is not silent.
// ---------- other worlds' chats in game ----------
// Each mod user picks which other worlds' local chat their mod shows ("[Мир: X] [PC] ..."). None by default.
const SHORT_NAMES = { 'Постройки #1': 'МП1', 'Постройки #2': 'МП2', 'Ресурсы #1': 'МР1', 'Ресурсы #2': 'МР2', 'Фермы': 'МФ', 'Торговля': 'ТЗ', 'Лобби': 'Лобби' };
function feedWorlds(uuid) {
	try {
		const v = JSON.parse(q.getFeedWorlds.get(uuid)?.feed_worlds || '[]');
		return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
	} catch {
		return [];
	}
}
function saveFeedWorlds(uuid, list) {
	const known = new Set(q.allWorlds.all().map((w) => w.name));
	q.setFeedWorlds.run(JSON.stringify([...new Set(list)].filter((w) => known.has(w))), uuid);
}
/** All worlds with on/off for this player, in tab order. */
function feedChoice(uuid) {
	const on = new Set(feedWorlds(uuid));
	return q.allWorlds.all().map((w) => ({ name: w.name, label: SHORT_NAMES[w.name] || w.name, on: on.has(w.name) }));
}

function cmpVersions(a, b) {
	const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
	for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
	return 0;
}

/** What changed between the player's version and `latest`, as plain text for a hover. */
function changelog(from, latest) {
	if (!latest || !Array.isArray(release.notes)) return undefined;
	const cmp = cmpVersions;
	const parts = release.notes
		.filter((n) => n.text && cmp(n.version, latest) <= 0 && (!from || cmp(n.version, from) > 0))
		.slice(0, 10)
		.map((n) => `${n.version}:\n${n.text}`);
	return parts.length ? parts.join('\n\n').slice(0, 4000) : undefined;
}

/**
 * The version a player's mod should nag about. Silent releases alone never trigger a reminder, but
 * once a player has to update anyway (older than the newest normal release) the reminder names the
 * very latest version, silent or not. Players who opted in hear about silent releases too.
 */
function notifyVersion(uuid, current) {
	if (release.notify === undefined || (uuid && q.userByUuid.get(uuid)?.silent_updates)) return release.version;
	if (release.notify && current && cmpVersions(current, release.notify) < 0) return release.version;
	return release.notify;
}
const SILENT = /\[silent\]/i;
async function refreshRelease() {
	const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=30`, {
		headers: { 'User-Agent': 'pepechat-site', Accept: 'application/vnd.github+json' },
	});
	if (res.status === 404) return;
	if (!res.ok) throw new Error('github ' + res.status);
	const list = (await res.json()).filter((r) => !r.draft && !r.prerelease);
	const r = list[0];
	if (!r) return;
	const ver = (x) => String(x.tag_name || '').replace(/^v/, '');
	const loud = list.find((x) => !SILENT.test(x.body || ''));
	const jar = (r.assets || []).find((a) => a.name.endsWith('.jar') && !a.name.includes('sources'));
	release = {
		version: ver(r),
		notify: loud ? ver(loud) : null, // the version mods nag about
		silent: SILENT.test(r.body || ''),
		url: jar ? jar.browser_download_url : null,
		page: r.html_url,
		name: jar ? jar.name : null,
		published: r.published_at,
		// notes of recent releases, newest first, for the in-game changelog
		notes: list.slice(0, 30).map((x) => ({ version: ver(x), text: String(x.body || '').replace(SILENT, '').trim().slice(0, 1500), silent: SILENT.test(x.body || ''), published: x.published_at })),
	};
	q.kvSet.run('release', JSON.stringify(release));
}

function schedule(fn, everyMs, name) {
	const run = () => fn().catch((e) => log(name, 'failed:', e.message));
	run();
	setInterval(run, everyMs);
}
schedule(refreshRelease, 10 * 60_000, 'release');
for (const [id, store] of Object.entries(emojiPacks)) schedule(() => store.refresh(), 6 * 3600_000, 'emoji ' + id);

// ---------- static ----------
const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.png': 'image/png',
	'.svg': 'image/svg+xml',
	'.woff2': 'font/woff2',
	'.ico': 'image/x-icon',
};

function serveFile(res, file, cache) {
	fs.stat(file, (err, st) => {
		if (err || !st.isFile()) return send(res, 404, 'not found');
		res.writeHead(200, {
			'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
			'Content-Length': st.size,
			'Cache-Control': cache,
		});
		fs.createReadStream(file).pipe(res);
	});
}

// ---------- rate limiting (per IP, very light) ----------
const hits = new Map();
function limited(ip, key, max, perMs) {
	const k = ip + '|' + key;
	const now = Date.now();
	let h = hits.get(k);
	if (!h || now - h.start > perMs) h = { start: now, n: 0 };
	h.n++;
	hits.set(k, h);
	return h.n > max;
}
setInterval(() => hits.clear(), 10 * 60_000);

// ---------- router ----------
const server = http.createServer(async (req, res) => {
	const url = new URL(req.url, 'http://x');
	const p = url.pathname;
	if (process.env.DEBUG_REQ) { const t0 = Date.now(); res.on('finish', () => log('req', req.method, req.url.slice(0, 60), res.statusCode, Date.now() - t0 + 'ms')); }
	const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
	try {
		if (req.method === 'POST' && p.startsWith('/api/')) {
			if (p === '/api/auth/challenge') {
				if (limited(ip, 'auth', 30, 600_000)) return send(res, 429, { error: 'slow down' });
				const serverId = crypto.randomBytes(10).toString('hex');
				challenges.set(serverId, Date.now() + 120_000);
				return send(res, 200, { serverId });
			}
			if (p === '/api/auth/verify') {
				if (limited(ip, 'verify', 30, 600_000)) return send(res, 429, { error: 'slow down' });
				const body = await readJson(req, 10_000);
				const name = str(body.name, 20);
				const serverId = str(body.serverId, 64);
				if (!name || !serverId || !challenges.has(serverId)) return send(res, 400, { error: 'bad challenge' });
				challenges.delete(serverId);
				const prof = await verifyMojang(name, serverId);
				if (!prof?.id) return send(res, 403, { error: 'not verified' });
				const uuid = dashed(prof.id);
				const now = Date.now();
				const version = str(body.version, 32) || '?';
				const isNew = !q.userByUuid.get(uuid);
				q.upsertUser.run(uuid, prof.name, now, now, version);
				if (isNew && !ADMIN_UUIDS.has(uuid)) {
					// the first ten players with the mod get a reward: tell the owner
					const place = q.allUsers.all().filter((u) => !ADMIN_UUIDS.has(u.uuid)).length;
					if (place <= 10) telegram.notifyOwner(`🎁 Новый игрок с модом PepeChat: <b>${prof.name}</b> — №${place} в очереди.`);
				}
				for (const [k, s] of sessions) if (s.uuid === uuid) sessions.delete(k);
				const token = crypto.randomBytes(24).toString('hex');
				sessions.set(token, { uuid, name: prof.name, version, world: null, lastSeen: now, players: [], playersAt: 0 });
				log(`auth: ${prof.name} (${version})`);
				// every 100th join, players who never logged in on the site get a hint from the mod
				let loginHint;
				if (body.join === true) {
					const joins = q.countJoin.get(uuid)?.joins || 0;
					if (joins % LOGIN_HINT_EVERY === 0 && !q.webLinked.get(uuid)) loginHint = joins;
				}
				const latest = notifyVersion(uuid, version);
				return send(res, 200, { token, latest, changelog: changelog(version, latest), standing: userStatus(uuid), loginHint: feedOpen() ? loginHint : undefined, feed: feedOpen() && feedWorlds(uuid).length > 0 });
			}
			if (p === '/api/web/login') {
				if (limited(ip, 'weblogin', 20, 600_000)) return send(res, 429, { error: 'slow down' });
				const body = await readJson(req, 2000);
				const name = str(body.name, 20);
				if (!name || !/^[A-Za-z0-9_]{1,20}$/.test(name)) return send(res, 400, { error: 'bad name' });
				let code = '';
				for (const b of crypto.randomBytes(6)) code += CODE_ALPHABET[b % CODE_ALPHABET.length];
				const nonce = crypto.randomBytes(24).toString('hex');
				const cc = chatPhrase();
				pendingLogins.set(nonce, { code, chatCode: cc, chatNorm: normPhrase(cc), name, name_lc: name.toLowerCase(), expires: Date.now() + LOGIN_TTL, done: null });
				return send(res, 200, { code: 'PC-' + code, chatCode: cc, worlds: watchedWorlds(), expires: Date.now() + LOGIN_TTL }, {
					'Set-Cookie': `pc_pending=${nonce}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${SECURE}`,
				});
			}
			if (p === '/api/web/poll') {
				const n = cookies(req).pc_pending;
				const pl = n && pendingLogins.get(n);
				if (!pl || pl.expires < Date.now()) return send(res, 200, { state: 'expired' });
				if (!pl.done) return send(res, 200, { state: 'waiting', worlds: watchedWorlds() });
				pendingLogins.delete(n);
				const token = crypto.randomBytes(32).toString('hex');
				const now = Date.now();
				q.webInsert.run(sha(token), pl.done.uuid, pl.done.name, now, now, pl.done.proven ? 1 : 0);
				log(`web login: ${pl.done.name}`);
				return send(res, 200, { state: 'ok', name: pl.done.name }, {
					'Set-Cookie': [
						`pc_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${SECURE}`,
						`pc_pending=; Path=/; Max-Age=0${SECURE}`,
					],
				});
			}
			if (p === '/api/me/prefs') {
				const w = webSession(req);
				if (!w) return send(res, 401, { error: 'login' });
				const body = await readJson(req, 1000);
				if (typeof body.silentUpdates === 'boolean') q.setSilentUpdates.run(body.silentUpdates ? 1 : 0, w.uuid);
				if (Array.isArray(body.feedWorlds)) saveFeedWorlds(w.uuid, body.feedWorlds.filter((x) => typeof x === 'string').slice(0, 50));
				return send(res, 200, { silentUpdates: !!q.userByUuid.get(w.uuid)?.silent_updates, feedWorlds: feedChoice(w.uuid) });
			}
			if (p === '/api/web/logout') {
				const t = cookies(req).pc_session;
				if (t) q.webDelete.run(sha(t));
				return send(res, 200, { ok: 1 }, { 'Set-Cookie': `pc_session=; Path=/; Max-Age=0${SECURE}` });
			}
			if (p === '/api/admin/access') {
				if (!isAdmin(req)) return send(res, 401, { error: 'auth' });
				const body = await readJson(req, 1000);
				if (!ACCESS_MODES.includes(body.mode)) return send(res, 400, { error: 'bad mode' });
				accessMode = body.mode;
				q.kvSet.run('access_mode', accessMode);
				seenCache.clear();
				// viewers reconnect and get checked again
				for (const r of sse) r.end();
				sse.clear();
				log(`admin: access -> ${accessMode}`);
				return send(res, 200, { mode: accessMode });
			}
			if (p === '/api/admin/status') {
				if (!isAdmin(req)) return send(res, 401, { error: 'auth' });
				const body = await readJson(req, 2000);
				const status = ['ok', 'trusted', 'suspect', 'blocked', 'auto'].includes(body.status) ? body.status : null;
				const uuid = str(body.uuid, 40);
				if (!status || !uuid) return send(res, 400, { error: 'bad request' });
				if (status === 'auto') {
					q.setStatus.run('ok', 0, uuid);
					q.setSoloVisible.run(1, uuid);
					reevaluate(uuid);
				} else {
					q.setStatus.run(status, 1, uuid);
					q.setSoloVisible.run(status === 'ok' || status === 'trusted' ? 1 : 0, uuid);
				}
				log(`admin: ${uuid} -> ${status}`);
				return send(res, 200, { ok: 1 });
			}
			const s = session(req);
			if (!s) return send(res, 401, { error: 'auth' });
			// Local chat of the other worlds, for mods that show it in game. The first call only
			// returns where the feed ends, so nobody gets a flood of old messages.
			if (p === '/api/feed') {
				const body = await readJson(req, 1000);
				const after = Math.max(0, Math.floor(+body.after || 0));
				if (!after || !feedOpen() || !feedWorlds(s.uuid).length) return send(res, 200, { last: q.lastMsgId.get()?.id || 0, messages: [] });
				const rows = q.feed.all(after, JSON.stringify(feedWorlds(s.uuid)), s.world || '');
				return send(res, 200, { last: rows.length ? rows[rows.length - 1].id : after, messages: rows.map((r) => ({ id: r.id, world: r.world, text: r.text, json: r.json })) });
			}
			if (p === '/api/feed/worlds') {
				// off while the site is not open: the mod answers "site not responding", no extra messages
				if (!feedOpen()) return send(res, 503, { error: 'off' });
				const body = await readJson(req, 2000);
				const cur = feedWorlds(s.uuid);
				if (body.all === true) saveFeedWorlds(s.uuid, q.allWorlds.all().map((w) => w.name));
				else if (body.none === true) saveFeedWorlds(s.uuid, []);
				else if (typeof body.toggle === 'string') {
					const name = body.toggle.trim();
					// the in-game list uses short names, accept both
					const w = q.allWorlds.all().find((x) => x.name === name || SHORT_NAMES[x.name] === name)?.name;
					if (w) saveFeedWorlds(s.uuid, cur.includes(w) ? cur.filter((x) => x !== w) : [...cur, w]);
				}
				return send(res, 200, { worlds: feedChoice(s.uuid), current: s.world || null });
			}
			if (p === '/api/link') {
				const body = await readJson(req, 2000);
				const code = String(body.code || '').toUpperCase().replace(/^PC-/, '');
				const ok = /^[A-Z2-9]{6}$/.test(code) && confirmLogin(code, s.uuid, s.name);
				return send(res, 200, { ok });
			}
			s.lastSeen = Date.now();
			if (p === '/api/ingest') {
				const body = await readJson(req);
				const n = ingest(s, body);
				return send(res, 200, { ok: n, latest: notifyVersion(s.uuid, s.version), standing: userStatus(s.uuid) });
			}
			if (p === '/api/presence') {
				const body = await readJson(req);
				if (userStatus(s.uuid) === 'blocked') return send(res, 200, { ok: 1, latest: notifyVersion(s.uuid, s.version), standing: 'blocked' });
				// the world is read from the tab-list header here, not trusted from the client
				const w = worldFromHeader(str(body.header, 4000) || '') || worldFromHeader(str(body.footer, 4000) || '') || cleanWorld(body.world);
				if (w) {
					s.world = w;
					q.upsertWorld.run(w, s.lastSeen, s.lastSeen);
				}
				if (Array.isArray(body.players)) {
					s.players = body.players.slice(0, 500).map((x) => ({
						name: str(x.name, 20),
						display: str(x.display, 20_000),
						skin: str(x.skin, 200),
						order: typeof x.order === 'number' ? x.order : 0,
					})).filter((x) => x.name);
					s.players.sort((a, b) => b.order - a.order || a.name.localeCompare(b.name));
					s.playersAt = s.lastSeen;
					for (const pl of s.players) if (pl.skin && /^https?:\/\/textures\.minecraft\.net\//.test(pl.skin)) q.upsertSkin.run(pl.name.toLowerCase(), pl.name, pl.skin, s.lastSeen);
				}
				s.version = str(body.version, 32) || s.version;
				q.touchUser.run(s.lastSeen, 0, s.uuid);
				// without a world in this very report the list may already belong to the next world
				const names = Array.isArray(body.names) ? [...new Set(body.names.slice(0, 500).map((x) => str(x, 20)).filter(Boolean))] : null;
				if (w && names?.length) observe(s, w, names, true, s.lastSeen);
				else if (w && s.playersAt) observe(s, w, s.players.map((x) => x.name), false, s.lastSeen);
				// players with the mod in this world, shown in the in-game tab list
				let mods = 0;
				const nowMs = Date.now();
				for (const o of sessions.values()) if (o.world && o.world === s.world && nowMs - o.lastSeen < ONLINE_MS && userStatus(o.uuid) !== 'blocked') mods++;
				return send(res, 200, { ok: 1, latest: notifyVersion(s.uuid, s.version), standing: userStatus(s.uuid), feed: feedOpen() && feedWorlds(s.uuid).length > 0, mods: feedOpen() ? mods : 0 });
			}
			if (p === '/api/bye') {
				leaderGone(s, Date.now());
				for (const [k, v] of sessions) if (v === s) sessions.delete(k);
				return send(res, 200, { ok: 1 });
			}
			return send(res, 404, { error: 'not found' });
		}

		if (req.method === 'OPTIONS') {
			res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET', 'Access-Control-Max-Age': '86400' });
			return res.end();
		}
		if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method');
		// the public read API can be used from any site
		if (PUBLIC_API.has(p) && accessMode === 'open') res.setHeader('Access-Control-Allow-Origin', '*');
		if (GATED.has(p)) {
			const a = readAccess(req);
			if (!a.ok) return send(res, 403, { error: a.reason === 'closed' ? CLOSED_TEXT : 'Чат видят только игроки PepeLand, вошедшие на сайте', access: a.reason });
		}
		if (p === '/api/access') {
			const a = readAccess(req);
			return send(res, 200, { mode: accessMode, ok: a.ok, reason: a.reason || null });
		}
		if (p === '/api/export') {
			if (limited(ip, 'export', 20, 3600_000)) return send(res, 429, { error: 'Не больше 20 выгрузок в час' });
			return exportHistory(url.searchParams, res);
		}

		if (p === '/api/messages') {
			const r = queryMessages(url.searchParams, isAdmin(req));
			return send(res, r.error ? 400 : 200, r);
		}
		if (p === '/api/top') {
			const r = top(url.searchParams);
			return send(res, r.error ? 400 : 200, r);
		}
		if (p === '/api/stats') return send(res, 200, { ...stats(), hourly: hourly() });
		if (p === '/api/online') return send(res, 200, await onlineStats());
		if (p === '/api/status') return send(res, 200, buildStatus());
		if (p === '/api/me') {
			const w = webSession(req);
			const access = readAccess(req);
			if (!w) return send(res, 200, { name: null, pending: pendingFor(req), access });
			// The mod version is only trusted if the mod was seen after the latest release came out.
			const u = q.userByUuid.get(w.uuid);
			const published = Date.parse(release.published || '') || 0;
			const upToDate = !!(u && release.version && u.version === release.version && u.last_seen >= published);
			return send(res, 200, { name: w.name, uuid: w.uuid, admin: isAdmin(req), modVersion: u?.version || null, num: u?.num || null, silentUpdates: !!u?.silent_updates, feedWorlds: u ? feedChoice(w.uuid) : null, hasMod: !!u, upToDate, access });
		}
		if (p === '/api/me/stats') {
			const w = webSession(req);
			if (!w) return send(res, 401, { error: 'login' });
			const tz = Math.max(-840, Math.min(840, Math.round(+url.searchParams.get('tz') || 0)));
			return send(res, 200, playerStats(db, { uuid: w.uuid, name: w.name, tz }));
		}
		if (p === '/api/me/history') {
			const w = webSession(req);
			if (!w) return send(res, 401, { error: 'login' });
			return send(res, 200, history(w.name, ...range(url)));
		}
		if (p === '/api/admin/online') {
			if (!isAdmin(req)) return send(res, 401, { error: 'auth' });
			return send(res, 200, onlineAt(+url.searchParams.get('at') || Date.now()));
		}
		if (p === '/api/admin/history') {
			if (!isAdmin(req)) return send(res, 401, { error: 'auth' });
			const name = (url.searchParams.get('name') || '').trim();
			if (!/^[A-Za-z0-9_]{1,20}$/.test(name)) return send(res, 400, { error: 'bad name' });
			return send(res, 200, history(name, ...range(url)));
		}
		if (p === '/api/changelog') return send(res, 200, { latest: release.version, notes: (release.notes || []).map((n) => ({ version: n.version, text: n.text, silent: !!n.silent, published: n.published || null })) }, { 'Cache-Control': 'public, max-age=300' });
		if (p === '/api/version') return send(res, 200, { version: release.version, download: '/download', page: release.page });
		if (p === '/api/emoji') {
			const store = emojiPacks[url.searchParams.get('pack') || 'pepeland'];
			if (!store) return send(res, 404, { error: 'unknown pack' });
			return send(res, 200, store.json(), { 'Cache-Control': 'public, max-age=600' });
		}
		if (p === '/api/stream') {
			res.writeHead(200, {
				'Content-Type': 'text/event-stream; charset=utf-8',
				'Cache-Control': 'no-store',
				Connection: 'keep-alive',
				'X-Accel-Buffering': 'no',
			});
			res.write('retry: 3000\n\n');
			res.write(`event: status\ndata: ${JSON.stringify(buildStatus())}\n\n`);
			// one viewer per browser: several tabs from the same IP and browser count once
			res.viewer = crypto.createHash('sha1').update(ip + '|' + (req.headers['user-agent'] || '')).digest('hex');
			sse.add(res);
			req.on('close', () => sse.delete(res));
			return;
		}
		if (p === '/api/admin/users') {
			if (!isAdmin(req)) return send(res, 401, { error: 'auth' });
			const online = new Map(onlineSessions().map((s) => [s.uuid, s]));
			const users = q.allUsers.all().map((u) => ({
				...u,
				online: online.has(u.uuid),
				world: online.get(u.uuid)?.world || null,
			}));
			return send(res, 200, { users });
		}
		if (p === '/download') {
			return send(res, 302, '', { Location: release.url || release.page });
		}
		if (p.startsWith('/emoji/')) {
			const f = emoji.file(p.slice(7));
			return f ? serveFile(res, f, 'public, max-age=31536000, immutable') : send(res, 404, 'not found');
		}
		if (p === '/healthz') return send(res, 200, 'ok');

		if (accessMode !== 'open' && !isAdmin(req)) {
			const isApiPage = p === '/api' || p === '/api/' || p === '/api.html';
			if (isApiPage) return send(res, 503, closedPage(accessMode === 'closed' ? CLOSED_TEXT : 'API временно выключено.'), { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
			if (accessMode === 'closed' && (p === '/' || p === '/index.html')) return send(res, 503, closedPage(CLOSED_TEXT + '</p><p>' + CLOSED_STAFF), { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
		}
		let file = p === '/' ? '/index.html' : p === '/admin' ? '/admin.html' : p === '/api' || p === '/api/' ? '/api.html' : p;
		file = path.normalize(path.join(PUBLIC, file));
		if (!file.startsWith(PUBLIC + path.sep)) return send(res, 404, 'not found');
		return serveFile(res, file, file.includes(path.sep + 'assets' + path.sep) ? 'public, max-age=86400' : 'no-cache');
	} catch (e) {
		log('error', p, e.message);
		if (!res.headersSent) send(res, 500, { error: 'internal' });
	}
});

telegram = startTelegram({
	// TELEGRAM_DISABLED=1 turns the channel and the bot off completely
	token: process.env.TELEGRAM_DISABLED === '1' ? '' : process.env.TELEGRAM_TOKEN,
	isOpen: () => accessMode === 'open',
	site: process.env.SITE_URL || 'https://pepechat.vadyanik.me',
	log,
	kv: { get: (k) => q.kvGet.get(k)?.v, set: (k, v) => q.kvSet.run(k, v) },
	getStatus: buildStatus,
	getStats: stats,
	getTop: top,
	search: (params) => queryMessages(params, false),
	emojiNames: () => {
		const out = {};
		for (const [c, g] of Object.entries(emoji.json().glyphs || {})) if (g.name) out[c] = g.name;
		return out;
	},
});

server.listen(PORT, HOST, () => log(`pepechat listening on ${HOST}:${PORT}`));
