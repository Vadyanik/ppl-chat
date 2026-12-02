import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.mjs';
import { classify, skinsFromJson, slimJson } from './parse.mjs';
import { EmojiStore } from './emoji.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.resolve(HERE, '../public');
const PORT = +(process.env.PORT || 8792);
const HOST = process.env.HOST || '127.0.0.1';
const DATA = process.env.DATA_DIR || path.resolve(HERE, '../data');
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const REPO = process.env.GITHUB_REPO || 'Vadyanik/ppl-chat';
const DEV_AUTH = process.env.DEV_AUTH === '1'; // skips Mojang check, local testing only

const ONLINE_MS = 50_000;
const log = (...a) => console.log(new Date().toISOString(), ...a);

const db = openDb(DATA);
const emoji = new EmojiStore(DATA, log);

// ---------- prepared statements ----------
const q = {
	findByKey: db.prepare('SELECT id, ts, ch, json, text, visible, reporters, world FROM messages WHERE key = ? ORDER BY id DESC LIMIT 1'),
	insertMsg: db.prepare(`INSERT INTO messages (ts, ch, world, sender, sender_uuid, text, text_lc, json, key, visible, reporters)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`),
	addReporter: db.prepare('INSERT OR IGNORE INTO message_reporters (message_id, uuid) VALUES (?, ?)'),
	countReporters: db.prepare('SELECT COUNT(*) AS n FROM message_reporters WHERE message_id = ?'),
	updateReporters: db.prepare('UPDATE messages SET reporters = ?, visible = ? WHERE id = ?'),
	replaceJson: db.prepare('UPDATE messages SET json = ?, text = ?, world = ? WHERE id = ?'),
	getMsg: db.prepare(`SELECT m.id, m.ts, m.ch, m.world, m.sender, m.text, m.json, s.url AS skin
		FROM messages m LEFT JOIN skins s ON s.name_lc = lower(m.sender) WHERE m.id = ?`),
	upsertUser: db.prepare(`INSERT INTO users (uuid, name, first_seen, last_seen, version) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(uuid) DO UPDATE SET name = excluded.name, last_seen = excluded.last_seen, version = excluded.version`),
	touchUser: db.prepare('UPDATE users SET last_seen = ?, msgs = msgs + ? WHERE uuid = ?'),
	countUsers: db.prepare('SELECT COUNT(*) AS n FROM users'),
	allUsers: db.prepare('SELECT uuid, name, first_seen, last_seen, version, msgs FROM users ORDER BY last_seen DESC'),
	upsertWorld: db.prepare(`INSERT INTO worlds (name, first_seen, last_seen) VALUES (?, ?, ?)
		ON CONFLICT(name) DO UPDATE SET last_seen = excluded.last_seen`),
	allWorlds: db.prepare('SELECT name, first_seen, last_seen FROM worlds ORDER BY first_seen'),
	upsertSkin: db.prepare(`INSERT INTO skins (name_lc, name, url, updated) VALUES (?, ?, ?, ?)
		ON CONFLICT(name_lc) DO UPDATE SET name = excluded.name, url = excluded.url, updated = excluded.updated`),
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

function broadcast(event, data) {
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
			for (const [name, url] of skinsFromJson(json)) q.upsertSkin.run(name.toLowerCase(), name, url, now);
			json = slimJson(json);
			const age = Math.min(Math.max(clientNow - (typeof m.t === 'number' ? m.t : clientNow), 0), 300_000);
			const ts = now - age;

			const prev = q.findByKey.get(c.key);
			const window = c.key.startsWith('m:') ? 3_600_000 : 30_000;
			if (prev && Math.abs(prev.ts - ts) < window) {
				q.addReporter.run(prev.id, s.uuid);
				const n = q.countReporters.get(prev.id).n;
				const visible = prev.visible || c.publicNow || quorum(n, c.world) ? 1 : 0;
				// Prefer the version that shows which world a global message came from.
				if (c.ch === 'global' && c.hasWorldPrefix && !/^\s*\[Мир:/.test(prev.text)) {
					q.replaceJson.run(json, text, c.world, prev.id);
				}
				if (n !== prev.reporters || visible !== prev.visible) q.updateReporters.run(n, visible, prev.id);
				if (visible && !prev.visible) broadcast('msg', rowToMsg(q.getMsg.get(prev.id)));
				continue;
			}
			const visible = c.publicNow ? 1 : 0;
			const r = q.insertMsg.run(ts, c.ch, c.world, c.sender, c.senderUuid, text, text.toLowerCase(), json, c.key, visible);
			const id = Number(r.lastInsertRowid);
			q.addReporter.run(id, s.uuid);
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

// ---------- status ----------
function buildStatus() {
	const online = onlineSessions();
	const tracked = new Map(); // world -> freshest session
	for (const s of online) {
		if (!s.world) continue;
		const cur = tracked.get(s.world);
		if (!cur || (s.playersAt || 0) > (cur.playersAt || 0)) tracked.set(s.world, s);
	}
	const worlds = q.allWorlds.all().map((w) => {
		const s = tracked.get(w.name);
		return {
			name: w.name,
			tracked: !!s,
			players: s ? s.players || [] : [],
		};
	});
	return {
		modUsers: q.countUsers.get().n,
		modOnline: new Set(online.map((s) => s.uuid)).size,
		globalTracked: online.length > 0,
		worlds,
		release: { version: release.version },
		emoji: emoji.json().version,
	};
}

let lastStatusJson = '';
setInterval(() => {
	const st = JSON.stringify(buildStatus());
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
function queryMessages(params) {
	const where = ['m.visible = 1'];
	const args = [];
	const before = parseInt(params.get('before') || '', 10);
	if (before > 0) {
		where.push('m.id < ?');
		args.push(before);
	}
	const after = parseInt(params.get('after') || '', 10);
	if (after > 0) {
		where.push('m.id > ?');
		args.push(after);
	}
	const f = (params.get('f') || '').split(',').filter(Boolean);
	if (f.length) {
		const parts = [];
		if (f.includes('g')) parts.push("m.ch = 'global'");
		const ws = f.filter((x) => x.startsWith('w:')).map((x) => x.slice(2));
		if (ws.length) {
			parts.push(`(m.ch != 'global' AND m.world IN (${ws.map(() => '?').join(',')}))`);
			args.push(...ws);
		}
		where.push(parts.length ? '(' + parts.join(' OR ') + ')' : '0');
	}
	const search = (params.get('q') || '').trim().toLowerCase().slice(0, 100);
	if (search) {
		where.push("(m.text_lc LIKE ? ESCAPE '\\' OR lower(m.sender) = ?)");
		args.push('%' + search.replace(/[\\%_]/g, (c) => '\\' + c) + '%', search);
	}
	const limit = Math.min(Math.max(parseInt(params.get('limit') || '100', 10) || 100, 1), 300);
	const order = after > 0 ? 'ASC' : 'DESC';
	const rows = db
		.prepare(
			`SELECT m.id, m.ts, m.ch, m.world, m.sender, m.text, m.json, s.url AS skin
			 FROM messages m LEFT JOIN skins s ON s.name_lc = lower(m.sender)
			 WHERE ${where.join(' AND ')} ORDER BY m.id ${order} LIMIT ?`,
		)
		.all(...args, limit);
	return rows.map(rowToMsg);
}

// ---------- GitHub release ----------
async function refreshRelease() {
	const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
		headers: { 'User-Agent': 'pepechat-site', Accept: 'application/vnd.github+json' },
	});
	if (res.status === 404) return;
	if (!res.ok) throw new Error('github ' + res.status);
	const r = await res.json();
	const jar = (r.assets || []).find((a) => a.name.endsWith('.jar') && !a.name.includes('sources'));
	release = {
		version: String(r.tag_name || '').replace(/^v/, ''),
		url: jar ? jar.browser_download_url : null,
		page: r.html_url,
		name: jar ? jar.name : null,
		published: r.published_at,
	};
	q.kvSet.run('release', JSON.stringify(release));
}

function schedule(fn, everyMs, name) {
	const run = () => fn().catch((e) => log(name, 'failed:', e.message));
	run();
	setInterval(run, everyMs);
}
schedule(refreshRelease, 10 * 60_000, 'release');
schedule(() => emoji.refresh(), 6 * 3600_000, 'emoji');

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
				q.upsertUser.run(uuid, prof.name, now, now, version);
				for (const [k, s] of sessions) if (s.uuid === uuid) sessions.delete(k);
				const token = crypto.randomBytes(24).toString('hex');
				sessions.set(token, { uuid, name: prof.name, version, world: null, lastSeen: now, players: [], playersAt: 0 });
				log(`auth: ${prof.name} (${version})`);
				return send(res, 200, { token, latest: release.version });
			}
			const s = session(req);
			if (!s) return send(res, 401, { error: 'auth' });
			s.lastSeen = Date.now();
			if (p === '/api/ingest') {
				const body = await readJson(req);
				const n = ingest(s, body);
				return send(res, 200, { ok: n, latest: release.version });
			}
			if (p === '/api/presence') {
				const body = await readJson(req);
				const w = cleanWorld(body.world);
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
				return send(res, 200, { ok: 1, latest: release.version });
			}
			if (p === '/api/bye') {
				for (const [k, v] of sessions) if (v === s) sessions.delete(k);
				return send(res, 200, { ok: 1 });
			}
			return send(res, 404, { error: 'not found' });
		}

		if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method');

		if (p === '/api/messages') return send(res, 200, { messages: queryMessages(url.searchParams) });
		if (p === '/api/status') return send(res, 200, buildStatus());
		if (p === '/api/version') return send(res, 200, { version: release.version, download: '/download', page: release.page });
		if (p === '/api/emoji') return send(res, 200, emoji.json(), { 'Cache-Control': 'public, max-age=600' });
		if (p === '/api/stream') {
			res.writeHead(200, {
				'Content-Type': 'text/event-stream; charset=utf-8',
				'Cache-Control': 'no-store',
				Connection: 'keep-alive',
				'X-Accel-Buffering': 'no',
			});
			res.write('retry: 3000\n\n');
			res.write(`event: status\ndata: ${JSON.stringify(buildStatus())}\n\n`);
			sse.add(res);
			req.on('close', () => sse.delete(res));
			return;
		}
		if (p === '/api/admin/users') {
			const h = req.headers.authorization || '';
			const ok =
				ADMIN_TOKEN &&
				h.startsWith('Bearer ') &&
				h.length - 7 === ADMIN_TOKEN.length &&
				crypto.timingSafeEqual(Buffer.from(h.slice(7)), Buffer.from(ADMIN_TOKEN));
			if (!ok) {
				limited(ip, 'admin', 1, 1);
				return send(res, 401, { error: 'auth' });
			}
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

		let file = p === '/' ? '/index.html' : p === '/admin' ? '/admin.html' : p;
		file = path.normalize(path.join(PUBLIC, file));
		if (!file.startsWith(PUBLIC + path.sep)) return send(res, 404, 'not found');
		return serveFile(res, file, file.includes(path.sep + 'assets' + path.sep) ? 'public, max-age=86400' : 'no-cache');
	} catch (e) {
		log('error', p, e.message);
		if (!res.headersSent) send(res, 500, { error: 'internal' });
	}
});

server.listen(PORT, HOST, () => log(`pepechat listening on ${HOST}:${PORT}`));
