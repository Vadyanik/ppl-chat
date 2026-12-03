// Telegram: a channel that mirrors the chat, and a bot that answers commands.
// The channel binds itself: the first channel where the bot is made an admin
// (or TELEGRAM_CHANNEL from the environment).

const API = 'https://api.telegram.org/bot';
const FLUSH_MS = 4000; // channel posts are batched: Telegram allows ~20 posts/min per chat
const MAX_LEN = 3900;

const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

export function startTelegram({ token, isOpen = () => true, site, log, kv, getStatus, getStats, getTop, search, emojiNames }) {
	if (!token) return { onMessage() {}, notifyOwner() {} };
	const owner = process.env.TELEGRAM_OWNER_ID || null;
	let channel = process.env.TELEGRAM_CHANNEL || kv.get('tg_channel') || null;
	let offset = 0;
	let queue = []; // lines waiting for the next channel post
	let specials = []; // standalone posts (tracking events)
	let pausedUntil = 0;

	const downloadButton = { text: '⬇️ Скачать мод (всегда последняя версия)', url: site + '/download' };
	const siteButton = { text: '🌐 Чат на сайте', url: site };

	async function call(method, body) {
		const res = await fetch(API + token + '/' + method, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body),
		});
		const j = await res.json().catch(() => ({}));
		if (!j.ok) {
			const retry = j.parameters?.retry_after;
			if (retry) pausedUntil = Date.now() + retry * 1000;
			throw new Error(`${method}: ${j.description || res.status}`);
		}
		return j.result;
	}

	const send = (chat_id, text, extra = {}) =>
		call('sendMessage', { chat_id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra });

	// Resource-pack emoji are private-use characters; Telegram can't show them.
	function clean(text) {
		const names = emojiNames();
		return text
			.replace(/￼/g, '')
			.replace(/[-]|[\u{F0000}-\u{FFFFD}]/gu, (c) => (names[c] ? ':' + names[c] + ':' : '▫️'))
			.replace(/\s+/g, ' ')
			.trim();
	}

	function line(m) {
		const time = new Date(m.ts).toLocaleTimeString('ru-RU', { timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit' });
		let text = clean(m.text);
		if (m.ch === 'global') {
			if (!/^\[Мир:/.test(text) && m.world) text = `[Мир: ${m.world}] ` + text;
			text = text.replace(/^(\[Мир: [^\]]*\])\s*\[G\]/, '$1 🌐');
			return `<code>${time}</code> ${esc(text)}`;
		}
		const tag = m.world ? `<b>[${esc(m.world)}]</b> ` : '';
		if (m.ch === 'system') return `<code>${time}</code> ${tag}<i>${esc(text)}</i>`;
		return `<code>${time}</code> ${tag}${esc(text)}`;
	}

	function trackPost(m) {
		const where = m.world ? `в мире <b>${esc(m.world)}</b>` : 'на сервере';
		if (m.text === 'start') return { text: `🟢 ${where[0].toUpperCase() + where.slice(1)} снова есть игрок с модом — чат записывается.` };
		if (!m.world) {
			return {
				text:
					'😭 <b>Никого с модом на сервере не осталось.</b>\n\n' +
					'Как так-то?! Чат PepeLand прямо сейчас никто не записывает, и всё, что там пишут, улетает в пустоту.\n\n' +
					'Пожалуйста, скачайте модик — он невидимый, ничего не меняет в игре и не трогает личные сообщения 🙏',
				reply_markup: { inline_keyboard: [[downloadButton], [siteButton]] },
			};
		}
		return { text: `⚫ ${where[0].toUpperCase() + where.slice(1)} больше никого с модом — чат этого мира не записывается.` };
	}

	function onMessage(m) {
		if (!channel) return;
		if (m.ch === 'join') return; // join/leave lines stay on the site only
		if (m.ch === 'track') {
			// close the running batch first so the marker lands in order
			specials.push({ lines: queue, post: trackPost(m) });
			queue = [];
			return;
		}
		queue.push(line(m));
	}

	async function postLines(lines) {
		let chunk = '';
		for (const l of lines) {
			if (chunk.length + l.length + 1 > MAX_LEN) {
				await send(channel, chunk, { disable_notification: true });
				chunk = '';
			}
			chunk += (chunk ? '\n' : '') + l;
		}
		if (chunk) await send(channel, chunk, { disable_notification: true });
	}

	async function flush() {
		if (!channel || Date.now() < pausedUntil) return;
		try {
			while (specials.length) {
				const sp = specials[0];
				if (sp.lines.length) {
					await postLines(sp.lines);
					sp.lines = [];
				}
				await send(channel, sp.post.text, { reply_markup: sp.post.reply_markup });
				specials.shift();
			}
			if (queue.length) {
				const lines = queue;
				queue = [];
				try {
					await postLines(lines);
				} catch (e) {
					queue = lines.concat(queue).slice(-2000); // try again later
					throw e;
				}
			}
		} catch (e) {
			log('telegram:', e.message);
		}
	}

	// ---------- bot commands ----------
	const num = (n) => new Intl.NumberFormat('ru-RU').format(n);

	function onlineText() {
		const st = getStatus();
		const out = [`👥 Мод установлен у <b>${num(st.modUsers)}</b>, сейчас онлайн с модом: <b>${num(st.modOnline)}</b>`, `👀 Смотрят сайт: <b>${num(st.viewers)}</b>`, ''];
		if (!st.globalTracked) out.push('Сейчас никого с модом нет — чат не записывается 😢');
		for (const w of st.worlds) {
			if (w.tracked) out.push(`🟢 <b>${esc(w.name)}</b> — ${w.players.length} в табе, с модом: ${w.mods}`);
			else out.push(`⚫ <b>${esc(w.name)}</b> — не отслеживается`);
		}
		return out.join('\n');
	}

	function statsText() {
		const t = getStats().totals;
		return [
			'📊 <b>Статистика PepeChat</b>',
			`Сообщений всего: <b>${num(t.messages)}</b> (за сутки ${num(t.today)})`,
			`В глобальном: ${num(t.global)} · в локальных: ${num(t.local)}`,
			`Писали в чат: ${num(t.writers)} (за сутки ${num(t.writersToday)})`,
			`Видели игроков в табе: ${num(t.seenPlayers)}`,
		].join('\n');
	}

	function topText(arg) {
		const periods = { день: 'day', сутки: 'day', day: 'day', неделя: 'week', week: 'week', месяц: 'month', month: 'month', всё: 'all', все: 'all', all: 'all' };
		const period = periods[(arg || '').toLowerCase()] || 'week';
		const r = getTop(new URLSearchParams({ period, chat: 'all' }));
		const names = { day: 'сутки', week: 'неделю', month: 'месяц', all: 'всё время' };
		if (!r.top?.length) return 'Пока пусто.';
		return [`🏆 <b>Топ по сообщениям за ${names[period]}</b>`, ...r.top.slice(0, 15).map((x, i) => `${i + 1}. ${esc(x.sender)} — ${num(x.n)}`)].join('\n');
	}

	function searchText(q) {
		if (!q) return 'Напиши, что искать: <code>/search продам алмазы</code>\nМожно <code>from:Ник</code>, <code>/regex/</code>, <code>world:Фермы</code>, <code>in:global</code>.';
		const r = search(new URLSearchParams({ q, limit: '15' }));
		if (r.error) return esc(r.error);
		if (!r.messages.length) return 'Ничего не нашлось.';
		const fmt = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
		return r.messages
			.reverse()
			.map((m) => `<code>${fmt.format(m.ts)}</code> ${esc(clean(m.text)).slice(0, 300)}`)
			.join('\n')
			.slice(0, MAX_LEN);
	}

	const HELP =
		'Я пересылаю чат PepeLand. Живой чат — в канале, а здесь можно спросить:\n' +
		'/online — кто где и что отслеживается\n/stats — статистика\n/top [день|неделя|месяц|всё] — топ по сообщениям\n' +
		'/search запрос — поиск по истории\n/download — скачать мод';

	async function onUpdate(u) {
		if (u.my_chat_member) {
			const c = u.my_chat_member.chat;
			const st = u.my_chat_member.new_chat_member?.status;
			if (c.type === 'channel' && st === 'administrator' && !channel) {
				channel = String(c.id);
				kv.set('tg_channel', channel);
				log(`telegram: bound to channel ${c.title} (${c.id})`);
				await send(channel, '👋 Теперь здесь будет чат PepeLand в реальном времени.', {
					reply_markup: { inline_keyboard: [[siteButton], [downloadButton]] },
				}).catch((e) => log('telegram:', e.message));
			}
			return;
		}
		const msg = u.message;
		if (!msg?.text || msg.chat.type !== 'private') return;
		const [cmd0, ...rest] = msg.text.trim().split(/\s+/);
		const cmd = cmd0.split('@')[0].toLowerCase();
		const arg = rest.join(' ');
		let text;
		let markup;
		if (!isOpen()) text = 'Сайт на рассмотрении у администрации, подождите пожалуйста';
		else if (cmd === '/online') text = onlineText();
		else if (cmd === '/stats') text = statsText();
		else if (cmd === '/top') text = topText(arg);
		else if (cmd === '/search') text = searchText(arg);
		else if (cmd === '/download') {
			text = 'Мод PepeChat для Minecraft 26.3 (Fabric, нужен Fabric API). Кнопка всегда ведёт на последнюю версию.';
			markup = { inline_keyboard: [[downloadButton]] };
		} else {
			text = HELP;
			markup = { inline_keyboard: [[siteButton], [downloadButton]] };
		}
		await send(msg.chat.id, text, markup ? { reply_markup: markup } : {});
	}

	async function poll() {
		for (;;) {
			try {
				const updates = await call('getUpdates', { offset, timeout: 50, allowed_updates: ['message', 'my_chat_member'] });
				for (const u of updates) {
					offset = u.update_id + 1;
					await onUpdate(u).catch((e) => log('telegram:', e.message));
				}
			} catch (e) {
				log('telegram poll:', e.message);
				await new Promise((r) => setTimeout(r, 5000));
			}
		}
	}

	call('setMyCommands', {
		commands: [
			{ command: 'online', description: 'Кто где и что отслеживается' },
			{ command: 'stats', description: 'Статистика' },
			{ command: 'top', description: 'Топ по сообщениям' },
			{ command: 'search', description: 'Поиск по истории чата' },
			{ command: 'download', description: 'Скачать мод' },
		],
	}).catch((e) => log('telegram:', e.message));
	poll();
	setInterval(flush, FLUSH_MS);
	log(`telegram: started${channel ? ', channel ' + channel : ', waiting to be added to a channel'}`);
	function notifyOwner(text) {
		if (owner) send(owner, text).catch((e) => log('telegram:', e.message));
	}
	return { onMessage, notifyOwner };
}
