// Everything we know about one player, for their own "my stats" page.
// All day/hour buckets are in the viewer's time zone (tz = minutes east of UTC).

const DAY = 86400_000;
const SESSION_GAP = 5 * 60_000; // presence pieces closer than this are one play session
const REPLY_WINDOW = 120_000; // a message this soon after someone else's counts as talking to them
const CHAT = "ch IN ('global', 'local') AND visible = 1";

const STOP = new Set(`и в во не что он на я с со как а то все она так его но да ты к у же вы за бы по только ее мне было вот от меня еще нет о из ему теперь когда даже ну вдруг ли если уже или ни быть был него до вас нибудь опять уж вам ведь там потом себя ничего ей может они тут где есть надо ней для мы тебя их чем была сам чтоб без будто чего раз тоже себе под будет ж тогда кто этот того потому этого какой совсем ним здесь этом один почти мой тем чтобы нее сейчас были куда зачем всех никогда можно при наконец два об другой хоть после над больше тот через эти нас про всего них какая много разве три эту моя впрочем хорошо свою этой перед иногда лучше чуть том нельзя такой им более всегда конечно всю между это че чё щас тебе там тут кто как типа просто вообще есть нету него неё the and you for что-то кто-то`.split(/\s+/));

const LAUGH = /(ха){2,}|(ах){2,}|(хе){2,}|(хи){2,}|лол|кек|xd|хд|ору|lol|lmao|😂|🤣/i;
const EMOJI = /\p{Extended_Pictographic}/gu;

let st = null;
function prep(db) {
	if (st) return st;
	st = {
		user: db.prepare('SELECT num, first_seen, joins, msgs, agree FROM users WHERE uuid = ?'),
		mine: db.prepare(`SELECT id, ts, ch, world, sender, text FROM messages WHERE ${CHAT} AND sender = ? COLLATE NOCASE ORDER BY id`),
		dataStart: db.prepare(`SELECT MIN(ts) AS t FROM messages WHERE ${CHAT}`),
		senders: db.prepare(`SELECT lower(sender) AS s, COUNT(*) AS n FROM messages WHERE ${CHAT} AND sender IS NOT NULL GROUP BY lower(sender) ORDER BY n DESC`),
		allChat: db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE ${CHAT}`),
		partners: db.prepare(`
			WITH s AS (
				SELECT sender, ts,
					LAG(sender) OVER w AS ps, LAG(ts) OVER w AS pts
				FROM messages WHERE ${CHAT} AND sender IS NOT NULL
				WINDOW w AS (PARTITION BY ch, CASE WHEN ch = 'global' THEN '' ELSE world END ORDER BY id)
			)
			SELECT other, COUNT(*) AS n FROM (
				SELECT ps AS other FROM s WHERE lower(sender) = ?1 AND ps IS NOT NULL AND lower(ps) != ?1 AND ts - pts < ${REPLY_WINDOW}
				UNION ALL
				SELECT sender AS other FROM s WHERE lower(ps) = ?1 AND lower(sender) != ?1 AND ts - pts < ${REPLY_WINDOW}
			) GROUP BY lower(other) ORDER BY n DESC LIMIT 5`),
		mentions: db.prepare(`SELECT sender, COUNT(*) AS n FROM messages
			WHERE ${CHAT} AND sender IS NOT NULL AND lower(sender) != ?1 AND instr(text_lc, ?1) > 0
			GROUP BY lower(sender) ORDER BY n DESC`),
		presence: db.prepare('SELECT world, start, "end" FROM presence WHERE name_lc = ? ORDER BY start'),
		presTotals: db.prepare('SELECT name_lc, SUM("end" - start) AS ms FROM presence GROUP BY name_lc ORDER BY ms DESC'),
	};
	return st;
}

/** The text the player typed: everything after "Name: ". */
function bodyOf(m) {
	const i = m.text.indexOf(m.sender + ': ');
	return i >= 0 ? m.text.slice(i + m.sender.length + 2) : m.text;
}

const dayStr = (local) => new Date(local).toISOString().slice(0, 10);

function streaks(days, todayKey) {
	// days: sorted unique 'YYYY-MM-DD'
	let best = 0, run = 0, prev = null;
	for (const d of days) {
		run = prev && Date.parse(d) - Date.parse(prev) === DAY ? run + 1 : 1;
		best = Math.max(best, run);
		prev = d;
	}
	// current streak counts if the last active day is today or yesterday
	let cur = 0;
	if (prev && Date.parse(todayKey) - Date.parse(prev) <= DAY) cur = run;
	return { best, cur };
}

export function playerStats(db, { uuid, name, tz }) {
	const s = prep(db);
	const off = tz * 60_000;
	const lc = name.toLowerCase();
	const now = Date.now();
	const today = dayStr(now + off);
	const u = s.user.get(uuid) || {};

	// ---------- chat ----------
	const mine = s.mine.all(name);
	const hours = new Array(24).fill(0);
	const weekdays = new Array(7).fill(0); // Monday first
	const perDay = {};
	const worlds = {};
	const words = new Map();
	const emojis = new Map();
	let chars = 0, wordCount = 0, caps = 0, questions = 0, exclaims = 0, laughs = 0, global = 0;
	let longest = null;
	for (const m of mine) {
		const body = bodyOf(m);
		const d = new Date(m.ts + off);
		hours[d.getUTCHours()]++;
		weekdays[(d.getUTCDay() + 6) % 7]++;
		const key = dayStr(m.ts + off);
		perDay[key] = (perDay[key] || 0) + 1;
		if (m.ch === 'global') global++;
		else if (m.world) worlds[m.world] = (worlds[m.world] || 0) + 1;
		chars += body.length;
		if (!longest || body.length > longest.text.length) longest = { text: body, ts: m.ts };
		const letters = body.replace(/[^a-zа-яё]/gi, '');
		if (letters.length >= 4 && letters === letters.toUpperCase()) caps++;
		if (body.includes('?')) questions++;
		if (body.includes('!')) exclaims++;
		if (LAUGH.test(body)) laughs++;
		for (const e of body.match(EMOJI) || []) emojis.set(e, (emojis.get(e) || 0) + 1);
		for (const w of body.toLowerCase().match(/[a-zа-яё0-9]+/gi) || []) {
			wordCount++;
			if (w.length < 3 || STOP.has(w) || /^\d+$/.test(w)) continue;
			words.set(w, (words.get(w) || 0) + 1);
		}
	}
	const top = (map, n) => [...map].sort((a, b) => b[1] - a[1]).slice(0, n);
	const senders = s.senders.all();
	const rank = senders.findIndex((x) => x.s === lc) + 1;
	const allChat = s.allChat.get().n;
	const chatDays = Object.keys(perDay).sort();
	const busiest = Object.entries(perDay).sort((a, b) => b[1] - a[1])[0];
	const mentionRows = s.mentions.all(lc);
	const pick = (m) => m && { text: bodyOf(m), ts: m.ts, ch: m.ch, world: m.world };

	const chat = {
		total: mine.length,
		global,
		local: mine.length - global,
		rank: rank || null,
		senders: senders.length,
		share: allChat ? mine.length / allChat : 0,
		chars,
		words: wordCount,
		avgLen: mine.length ? chars / mine.length : 0,
		longest,
		first: pick(mine[0]),
		last: pick(mine[mine.length - 1]),
		hours,
		weekdays,
		perDay,
		busiest: busiest ? { day: busiest[0], n: busiest[1] } : null,
		activeDays: chatDays.length,
		streak: streaks(chatDays, today),
		worlds: Object.entries(worlds).sort((a, b) => b[1] - a[1]),
		topWords: top(words, 12),
		topEmoji: top(emojis, 6),
		caps, questions, exclaims, laughs,
		partners: s.partners.all(lc).map((r) => [r.other, r.n]),
		mentions: {
			total: mentionRows.reduce((a, r) => a + r.n, 0),
			top: mentionRows.slice(0, 5).map((r) => [r.sender, r.n]),
		},
	};

	// ---------- online ----------
	const pres = s.presence.all(lc);
	const oHours = new Array(24).fill(0);
	const oWeek = new Array(7).fill(0);
	const oDay = {};
	const oWorlds = {};
	let total = 0;
	for (const p of pres) {
		const ms = Math.max(p.end - p.start, 0);
		total += ms;
		oWorlds[p.world] = (oWorlds[p.world] || 0) + ms;
		// spread the interval over the local hours it covers
		let t = p.start;
		while (t < p.end) {
			const local = t + off;
			const hourEnd = Math.floor(local / 3600_000 + 1) * 3600_000 - off;
			const piece = Math.min(hourEnd, p.end) - t;
			const d = new Date(local);
			oHours[d.getUTCHours()] += piece;
			oWeek[(d.getUTCDay() + 6) % 7] += piece;
			const key = dayStr(local);
			oDay[key] = (oDay[key] || 0) + piece;
			t += piece;
		}
	}
	// glue the pieces (one per world visit) into play sessions
	const sessions = [];
	for (const p of pres) {
		const last = sessions[sessions.length - 1];
		if (last && p.start - last.end <= SESSION_GAP) last.end = Math.max(last.end, p.end);
		else sessions.push({ start: p.start, end: p.end });
	}
	const longestSession = sessions.reduce((a, x) => (!a || x.end - x.start > a.end - a.start ? x : a), null);
	const presTotals = s.presTotals.all();
	const oRank = presTotals.findIndex((x) => x.name_lc === lc) + 1;
	const playDays = Object.keys(oDay).filter((k) => oDay[k] >= 60_000).sort();
	const oBusiest = Object.entries(oDay).sort((a, b) => b[1] - a[1])[0];
	// first visit to each world
	const firstVisit = {};
	for (const p of pres) if (!(p.world in firstVisit)) firstVisit[p.world] = p.start;

	const online = {
		total,
		rank: oRank || null,
		players: presTotals.length,
		worlds: Object.entries(oWorlds).sort((a, b) => b[1] - a[1]),
		firstVisit,
		hours: oHours,
		weekdays: oWeek,
		perDay: oDay,
		busiest: oBusiest ? { day: oBusiest[0], ms: oBusiest[1] } : null,
		activeDays: playDays.length,
		streak: streaks(playDays, today),
		sessions: sessions.length,
		avgSession: sessions.length ? total / sessions.length : 0,
		longestSession,
		first: pres[0]?.start || null,
		last: pres.length ? pres[pres.length - 1].end : null,
	};

	return {
		name,
		num: u.num || null,
		joins: u.joins || 0,
		modSince: u.first_seen || null,
		modMsgs: u.msgs || 0,
		confirmed: u.agree || 0,
		dataStart: s.dataStart.get().t,
		now,
		chat,
		online,
	};
}
