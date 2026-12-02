// Classification of PepeLand chat lines.
//
// Player messages carry a hidden hover with "flpm_<message uuid> flps_<sender uuid>"
// and the nickname is clickable with insertion "/tell <nick> ". Everything else
// is a server or plugin message.

const FLPM = /flpm_([0-9a-f-]{36})/i;
const FLPS = /flps_([0-9a-f-]{36})/i;
const TELL = /"insertion"\s*:\s*"\/tell ([A-Za-z0-9_]{1,20}) "/;
const GLOBAL_WORLD = /^\s*\[Мир: ([^\]]{1,40})\]\s*\[G\]/;
const GLOBAL = /^\s*\[G\]/;
const DM = /^.{0,16}?\[[^\][]{0,48}(?:→|->|⇨|⟶|»)[^\][]{0,48}\]/;
const JOIN_LEAVE = /^\W{0,3}\[[+-]\]\W{0,3}([A-Za-z0-9_]{1,20})$/;
// Mass kicks on restart/maintenance: one line per player, pure spam.
const KICKED = / has been kicked from the game$|^\S+ был кикнут/;
// Lobby gadget-chest spam: never stored or shown anywhere.
const GADGETS = /^\W{0,3}\[Меню Гаджетов\]|Сундук с Приколами/;
const PERSONAL = /^(?:\W{0,4})(?:Вы |Вам |Вас |Ваш|Твой |Тебе |У вас |\[Друзья\]|PepeLand • Друзья|● |○ |Страница \d+\/\d+)|• Был в сети|\[Удалить\]/;

// Server-wide announcements that are safe to show even if only one player reported them.
const BROADCAST = [/^\[PPL\d*\]/, /^\[Maintenance\]/];
const PUBLIC_SYSTEM = [
	/^\[PPL\d*\]/,
	/^\[Maintenance\]/,
];
const PUBLIC_TRANSLATE = /"translate"\s*:\s*"(death\.|chat\.type\.advancement)/;

export function normalizeText(text) {
	return text.replace(/￼/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * @returns null when the line must be dropped, otherwise
 * { ch, world, sender, senderUuid, key, publicNow }
 */
export function classify(text, json, reporterWorld) {
	const t = normalizeText(text);
	if (!t) return null;
	if (t.startsWith('✉') || DM.test(t) || KICKED.test(t)) return null;
	// "[+] Nick" / "[-] Nick": stored, but the site only shows them to viewers who turn them on
	const jl = JOIN_LEAVE.exec(t);
	if (jl) return { ch: 'join', world: null, sender: jl[1], senderUuid: null, key: 'j:' + t, publicNow: true };
	if (json && /"translate"\s*:\s*"multiplayer\.(?:player\.(?:left|joined)|disconnect)/.test(json)) return null;
	if (json && json.includes('commands.message.display')) return null;
	// "/me does something": the vanilla emote, seen by everyone in the world
	const emote = json && json.includes('"chat.type.emote"') ? parseEmote(json) : null;
	if (emote) return { ch: 'local', world: reporterWorld || null, sender: emote.name, senderUuid: emote.uuid, key: 'e:' + (reporterWorld || '') + ':' + t, publicNow: true };

	const flpm = json && FLPM.exec(json);
	const flps = json && FLPS.exec(json);
	const tell = json && TELL.exec(json);
	const sender = tell ? tell[1] : null;
	const senderUuid = flps ? flps[1] : null;

	let gw = GLOBAL_WORLD.exec(t);
	if (gw || GLOBAL.test(t)) {
		const world = gw ? gw[1].trim() : reporterWorld || null;
		return {
			ch: 'global',
			world,
			sender,
			senderUuid,
			key: flpm ? 'm:' + flpm[1] : 'g:' + stripGlobalPrefix(t),
			publicNow: true,
			hasWorldPrefix: !!gw,
		};
	}
	if (flpm && !sender) {
		// plugin lines (custom death messages and the like) carry the id but have no author
		return { ch: 'system', world: reporterWorld || null, sender: null, senderUuid: null, key: 'm:' + flpm[1], publicNow: true };
	}
	if (flpm) {
		return { ch: 'local', world: reporterWorld || null, sender, senderUuid, key: 'm:' + flpm[1], publicNow: true };
	}
	if (PERSONAL.test(t) || GADGETS.test(t)) return null;
	// server-wide announcements arrive in every world at once: one line, not tied to a world
	if (BROADCAST.some((r) => r.test(t))) return { ch: 'system', world: null, sender: null, senderUuid: null, key: 'b:' + t, publicNow: true };
	const publicNow = PUBLIC_SYSTEM.some((r) => r.test(t)) || (json != null && PUBLIC_TRANSLATE.test(json));
	return { ch: 'system', world: reporterWorld || null, sender: null, senderUuid: null, key: 's:' + (reporterWorld || '') + ':' + t, publicNow };
}

function parseEmote(json) {
	try {
		const o = JSON.parse(json);
		if (o.translate !== 'chat.type.emote' || !Array.isArray(o.with)) return null;
		const who = o.with[0];
		const name = typeof who === 'object' && who ? who.insertion || who.text : who;
		if (!/^[A-Za-z0-9_]{1,20}$/.test(name || '')) return null;
		const ints = (who.hover_event || who.hoverEvent)?.uuid;
		let uuid = null;
		if (Array.isArray(ints) && ints.length === 4) {
			const hex = ints.map((n) => (n >>> 0).toString(16).padStart(8, '0')).join('');
			uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
		}
		return { name, uuid };
	} catch {
		return null;
	}
}

export function stripGlobalPrefix(t) {
	return t.replace(GLOBAL_WORLD, '').replace(GLOBAL, '').trim();
}

export function isPrivateLine(text) {
	const t = normalizeText(text);
	return t.startsWith('✉') || DM.test(t);
}

/** Pulls nickname -> skin url pairs out of "player" object components. */
export function skinsFromJson(json) {
	const out = [];
	if (!json || !json.includes('"player"')) return out;
	try {
		walk(JSON.parse(json), (node) => {
			const p = node.player;
			if (p && typeof p === 'object' && typeof p.name === 'string' && Array.isArray(p.properties)) {
				for (const prop of p.properties) {
					if (prop.name !== 'textures') continue;
					try {
						const tex = JSON.parse(Buffer.from(prop.value, 'base64').toString('utf8'));
						const url = tex?.textures?.SKIN?.url;
						if (url) out.push([p.name, url]);
					} catch {}
				}
			}
		});
	} catch {}
	return out;
}

function walk(node, fn) {
	if (Array.isArray(node)) {
		for (const n of node) walk(n, fn);
	} else if (node && typeof node === 'object') {
		fn(node);
		for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v, fn);
	}
}

/** "player" components carry signed texture blobs that are only noise for the site. */
export function slimJson(json) {
	if (!json || !json.includes('"properties"')) return json;
	try {
		const obj = JSON.parse(json);
		walk(obj, (node) => {
			if (node.player && typeof node.player === 'object') {
				const p = node.player;
				let skin = null;
				for (const prop of p.properties || []) {
					if (prop.name !== 'textures') continue;
					try {
						skin = JSON.parse(Buffer.from(prop.value, 'base64').toString('utf8'))?.textures?.SKIN?.url || null;
					} catch {}
				}
				node.player = { name: p.name, skin };
			}
		});
		return JSON.stringify(obj);
	} catch {
		return json;
	}
}
