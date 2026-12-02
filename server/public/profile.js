import { head } from './render.js';
import { fmtDur, worldColor } from './history.js';
import { wname } from './names.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const DAY = 86400_000;
const WD = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const WD_FULL = ['понедельник', 'вторник', 'среду', 'четверг', 'пятницу', 'субботу', 'воскресенье'];
const ONLINE = '#55FF55';
const CHAT = '#55FFFF';

function plural(n, one, few, many) {
	const m10 = n % 10, m100 = n % 100;
	if (m10 === 1 && m100 !== 11) return one;
	if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
	return many;
}
const num = (n) => Math.round(n).toLocaleString('ru-RU');
const pct = (x) => (x >= 0.1 ? Math.round(x * 100) : Math.round(x * 1000) / 10) + '%';
const dateFmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' });
const dateTimeFmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const dayLabel = (key) => dateFmt.format(new Date(key + 'T12:00:00'));
const dur = (ms) => (ms < 60_000 ? 'меньше минуты' : fmtDur(ms));
const hourRange = (h) => `${h}:00–${(h + 1) % 24}:00`;
const argmax = (a) => a.reduce((bi, v, i) => (v > a[bi] ? i : bi), 0);

function el(tag, cls, html) {
	const e = document.createElement(tag);
	if (cls) e.className = cls;
	if (html != null) e.innerHTML = html;
	return e;
}
function section(wrap, title) {
	const h = el('h3', null, esc(title));
	wrap.append(h);
	return h;
}

/** Vertical bars, one per bucket. `fmt` makes the tooltip text, labels go under some bars. */
function bars(values, { color, labels, fmt, every = 1 }) {
	const max = Math.max(...values, 1);
	const box = el('div', 'pbars');
	values.forEach((v, i) => {
		const col = el('div', 'pcol');
		col.dataset.tt = fmt(v, i);
		const b = el('i');
		b.style.height = (v ? Math.max((v / max) * 100, 3) : 0) + '%';
		b.style.background = color;
		col.append(b);
		box.append(col);
	});
	const axis = el('div', 'paxis');
	labels.forEach((l, i) => axis.append(el('span', null, i % every === 0 ? esc(l) : '')));
	axis.style.gridTemplateColumns = `repeat(${labels.length}, 1fr)`;
	box.style.gridTemplateColumns = `repeat(${values.length}, 1fr)`;
	const w = el('div', 'pchart');
	w.append(box, axis);
	return w;
}

/** Horizontal bar rows: [label, value, color, text]. */
function rows(items) {
	const max = Math.max(...items.map((x) => x[1]), 1);
	const box = el('div', 'prows');
	for (const [label, v, color, text] of items) {
		const r = el('div', 'prow');
		r.dataset.tt = `${label}: ${text}`;
		r.innerHTML = `<span class="l">${esc(label)}</span><span class="track"><i style="width:${Math.max((v / max) * 100, 2)}%;background:${color}"></i></span><span class="v">${esc(text)}</span>`;
		box.append(r);
	}
	return box;
}

function tiles(items) {
	const g = el('div', 'ptiles');
	for (const [big, small, tt] of items) {
		const t = el('div', 'ptile', `<b>${big}</b><span>${small}</span>`);
		if (tt) t.dataset.tt = tt;
		g.append(t);
	}
	return g;
}

function quote(label, m) {
	if (!m) return null;
	const where = m.ch === 'global' ? 'глобальный чат' : wname(m.world) || 'локальный чат';
	return el('div', 'pquote', `<span class="gray">${esc(label)} · ${dateTimeFmt.format(m.ts)} · ${esc(where)}</span><q>${esc(m.text)}</q>`);
}

// ---------- titles: what kind of player you are ----------
function badges(s) {
	const c = s.chat, o = s.online;
	const out = [];
	const add = (icon, name, why) => out.push([icon, name, why]);
	const shareOf = (arr, from, to) => {
		const tot = arr.reduce((a, b) => a + b, 0);
		if (!tot) return 0;
		let x = 0;
		for (let h = from; h !== to; h = (h + 1) % 24) x += arr[h];
		return x / tot;
	};
	const act = o.total ? o.hours : c.hours;
	if (o.total > 30 * 60_000 || c.total >= 10) {
		if (shareOf(act, 0, 5) > 0.3) add('🦉', 'Сова', 'Больше трети активности — с полуночи до 5 утра');
		else if (shareOf(act, 5, 11) > 0.35) add('🐓', 'Жаворонок', 'Чаще всего ты здесь с утра');
		else if (shareOf(act, 18, 0) > 0.6) add('🌆', 'Вечерний игрок', 'Больше половины активности — вечером');
	}
	if (s.num && s.num <= 10) add('🏅', 'Первопроходец', `Один из первых десяти, кто поставил мод (#${s.num})`);
	if (c.rank && c.rank <= 3 && c.total >= 10) add('👑', 'Голос сервера', `Место №${c.rank} по сообщениям среди ${c.senders} игроков`);
	else if (c.rank && c.rank <= 10 && c.total >= 10) add('🗣️', 'Болтун', `Топ-10 по сообщениям (№${c.rank})`);
	if (o.total > 3 * 3600_000 && c.total <= 3) add('🤐', 'Молчун', `${fmtDur(o.total)} в игре и всего ${c.total} ${plural(c.total, 'сообщение', 'сообщения', 'сообщений')}`);
	if (c.total >= 10) {
		if (c.caps / c.total > 0.2) add('📢', 'КАПСЛОК', `${pct(c.caps / c.total)} сообщений написаны капсом`);
		if (c.laughs / c.total > 0.15) add('😂', 'Хохотун', `${pct(c.laughs / c.total)} сообщений — смех`);
		if (c.questions / c.total > 0.35) add('❓', 'Почемучка', `${pct(c.questions / c.total)} сообщений — вопросы`);
		if (c.avgLen > 60) add('📜', 'Писатель', `В среднем ${Math.round(c.avgLen)} символов на сообщение`);
		else if (c.avgLen < 12) add('⚡', 'Краток', `В среднем всего ${Math.round(c.avgLen)} символов`);
		if (c.global / c.total > 0.7) add('🌍', 'Голос глобала', `${pct(c.global / c.total)} сообщений — в глобальный чат`);
	}
	if (o.worlds.length >= 5) add('🧭', 'Путешественник', `Побывал в ${o.worlds.length} мирах`);
	else if (o.total > 3600_000 && o.worlds[0] && o.worlds[0][1] / o.total > 0.85) add('🏠', 'Домосед', `${pct(o.worlds[0][1] / o.total)} времени — в мире «${wname(o.worlds[0][0])}»`);
	if (o.longestSession && o.longestSession.end - o.longestSession.start >= 4 * 3600_000) add('🏃', 'Марафонец', `Самая длинная сессия — ${fmtDur(o.longestSession.end - o.longestSession.start)}`);
	if (o.rank && o.rank <= 10 && o.total > 3600_000) add('⏳', 'Живёт на сервере', `Топ-10 по времени в игре (№${o.rank} из ${o.players})`);
	if (c.mentions.total >= 10) add('⭐', 'Популярный', `Тебя упоминали в чате ${c.mentions.total} раз`);
	if (Math.max(c.streak.best, o.streak.best) >= 7) add('🔥', 'Неделя без пропусков', `Серия ${Math.max(c.streak.best, o.streak.best)} дней подряд`);
	return out;
}

// ---------- fun facts ----------
function facts(s) {
	const c = s.chat, o = s.online;
	const f = [];
	if (c.chars) {
		const typing = c.chars / 200; // ~200 characters per minute
		f.push(`Если всё, что ты написал, напечатать заново, уйдёт примерно ${typing < 1 ? 'меньше минуты' : fmtDur(typing * 60_000)}.`);
		const tweets = c.chars / 280;
		if (tweets >= 1) f.push(`Это ${num(tweets)} ${plural(Math.round(tweets), 'твит', 'твита', 'твитов')} или ${c.words >= 250 ? num(c.words / 250) + ' ' + plural(Math.round(c.words / 250), 'страница', 'страницы', 'страниц') + ' книги' : num(c.words) + ' ' + plural(c.words, 'слово', 'слова', 'слов')}.`);
	}
	if (o.total >= 3600_000 && c.total) {
		const perHour = c.total / (o.total / 3600_000);
		f.push(`Ты пишешь ${perHour >= 1 ? 'в среднем ' + (Math.round(perHour * 10) / 10) + ' сообщ. в час игры' : 'одно сообщение за ' + fmtDur(o.total / c.total) + ' игры'}.`);
	}
	if (o.total >= 20 * 60_000) {
		const speedruns = o.total / (10 * 60_000);
		f.push(`За это время можно было пройти Minecraft спидраном ${num(speedruns)} ${plural(Math.round(speedruns), 'раз', 'раза', 'раз')} (по 10 минут).`);
		const nights = o.total / (20 * 60_000);
		f.push(`Или прожить ${num(nights)} ${plural(Math.round(nights), 'игровые сутки', 'игровых суток', 'игровых суток')} — по 20 минут каждые.`);
	}
	if (o.total && s.dataStart) {
		const since = s.now - Math.max(s.dataStart, o.first || s.dataStart);
		if (since > 3600_000) f.push(`С тех пор как сайт тебя увидел, ты провёл в игре ${pct(Math.min(o.total / since, 1))} всего времени.`);
	}
	if (c.longest && c.longest.text.length > 40) f.push(`Твоё самое длинное сообщение — ${c.longest.text.length} символов.`);
	if (c.busiest && c.busiest.n >= 5) f.push(`Самый разговорчивый день — ${dayLabel(c.busiest.day)}: ${c.busiest.n} ${plural(c.busiest.n, 'сообщение', 'сообщения', 'сообщений')}.`);
	if (o.busiest && o.busiest.ms >= 30 * 60_000) f.push(`Больше всего ты играл ${dayLabel(o.busiest.day)} — ${fmtDur(o.busiest.ms)}.`);
	const wdo = argmax(o.weekdays), wdc = argmax(c.weekdays);
	if (o.total) f.push(`Твой любимый день для игры — ${WD_FULL[wdo]}.`);
	if (c.total >= 5 && wdc !== wdo) f.push(`А болтаешь больше всего в ${WD_FULL[wdc]}.`);
	return f;
}

// ---------- calendar ----------
function calendar(s, worldsList) {
	const o = s.online, c = s.chat;
	const today = new Date(s.now);
	today.setHours(12, 0, 0, 0);
	const start = new Date(Math.max(s.dataStart || s.now, s.now - 26 * 7 * DAY));
	start.setHours(12, 0, 0, 0);
	// back up to Monday
	start.setTime(start.getTime() - ((start.getDay() + 6) % 7) * DAY);
	const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
	const max = Math.max(...Object.values(o.perDay), 1);
	const grid = el('div', 'pcal');
	const wdcol = el('div', 'pcal-wd');
	WD.forEach((w, i) => wdcol.append(el('span', null, i % 2 === 0 ? w : '')));
	grid.append(wdcol);
	let col = null;
	for (let d = new Date(start); d <= today; d = new Date(d.getTime() + DAY)) {
		if ((d.getDay() + 6) % 7 === 0 || !col) {
			col = el('div', 'pcal-col');
			grid.append(col);
		}
		const k = key(d);
		const ms = o.perDay[k] || 0;
		const n = c.perDay[k] || 0;
		const cell = el('i');
		const level = ms ? Math.min(4, Math.ceil((ms / max) * 4)) : n ? 1 : 0;
		cell.className = 'l' + level;
		const before = d.getTime() < (s.dataStart || 0) - DAY;
		if (before) cell.className = 'pre';
		cell.dataset.tt = before
			? `${dayLabel(k)}: сайт ещё не работал`
			: `${dayLabel(k)}: ${ms ? fmtDur(ms) + ' в игре' : 'не в игре'}${n ? ', ' + n + ' ' + plural(n, 'сообщение', 'сообщения', 'сообщений') : ''}`;
		col.append(cell);
	}
	const legend = el('div', 'pcal-legend', '<span class="gray">меньше</span><i class="l0"></i><i class="l1"></i><i class="l2"></i><i class="l3"></i><i class="l4"></i><span class="gray">больше</span>');
	const w = el('div', 'pcal-wrap');
	w.append(grid, legend);
	return w;
}

export function renderProfile(body, s, worldsList) {
	const c = s.chat, o = s.online;
	const wrap = el('div', 'hist prof');

	// ---------- header ----------
	const top = el('div', 'pid');
	top.innerHTML = s.num
		? `<div class="big">PepeChat ID <span class="yellow">#${s.num}</span></div>
			<div class="gray">${s.num === 1 ? 'Ты первым поставил мод' : `Ты ${s.num}-м поставил мод`}${s.modSince ? ' · ' + dateFmt.format(s.modSince) : ''}</div>`
		: '<div class="gray">Мод на этом аккаунте сайт ещё не видел</div>';
	const sub = [];
	if (s.joins) sub.push(`заходов на сервер с модом: <b>${num(s.joins)}</b>`);
	if (s.modMsgs) sub.push(`твой мод прислал <b>${num(s.modMsgs)}</b> ${plural(s.modMsgs, 'строку', 'строки', 'строк')} чата${s.confirmed ? `, из них <b>${num(s.confirmed)}</b> подтвердили другие` : ''}`);
	if (sub.length) top.append(el('div', 'gray', sub.join(' · ')));
	wrap.append(top);

	const bs = badges(s);
	if (bs.length) {
		section(wrap, 'Звания');
		const b = el('div', 'pbadges');
		for (const [icon, name, why] of bs) {
			const x = el('span', 'pbadge', `${icon} ${esc(name)}`);
			x.dataset.tt = why;
			b.append(x);
		}
		wrap.append(b);
	}

	// ---------- headline numbers ----------
	section(wrap, 'Главное');
	const ls = o.longestSession ? o.longestSession.end - o.longestSession.start : 0;
	wrap.append(tiles([
		[num(c.total), plural(c.total, 'сообщение', 'сообщения', 'сообщений'), `${c.global} в глобальный чат, ${c.local} в локальный`],
		[c.rank ? '№' + c.rank : '—', 'место по сообщениям', c.rank ? `Из ${c.senders} игроков, которые писали в чат` : 'Ты ещё ничего не писал'],
		[o.total ? fmtDur(o.total) : '0', 'в игре', 'Только то время, когда в твоём мире был хоть кто-то с модом'],
		[o.rank ? '№' + o.rank : '—', 'место по онлайну', o.rank ? `Из ${o.players} игроков, которых видел сайт` : ''],
		[num(o.sessions), plural(o.sessions, 'заход', 'захода', 'заходов'), o.sessions ? `В среднем по ${fmtDur(o.avgSession)}` : ''],
		[ls ? fmtDur(ls) : '—', 'рекорд сессии', o.longestSession ? `${dateTimeFmt.format(o.longestSession.start)} — ${dateTimeFmt.format(o.longestSession.end)}` : ''],
		[num(Math.max(o.streak.cur, c.streak.cur)), 'дней подряд сейчас', `Лучшая серия: ${Math.max(o.streak.best, c.streak.best)} дн.`],
		[pct(c.share), 'всего чата — твоё', `${num(c.total)} из всех сообщений, которые видел сайт`],
	]));

	// ---------- when ----------
	const hrs = [...Array(24).keys()].map(String);
	if (o.total) {
		const peak = argmax(o.hours);
		section(wrap, 'Когда ты играешь');
		wrap.append(el('p', 'gray', `Чаще всего — с ${hourRange(peak)}`));
		wrap.append(bars(o.hours.map((ms) => ms / 60_000), { color: ONLINE, labels: hrs, every: 3, fmt: (v, i) => `${hourRange(i)}: ${dur(v * 60_000)} всего` }));
	}
	if (c.total) {
		const peak = argmax(c.hours);
		section(wrap, 'Когда ты пишешь');
		wrap.append(el('p', 'gray', `Больше всего сообщений — с ${hourRange(peak)}`));
		wrap.append(bars(c.hours, { color: CHAT, labels: hrs, every: 3, fmt: (v, i) => `${hourRange(i)}: ${v} ${plural(v, 'сообщение', 'сообщения', 'сообщений')}` }));
	}
	if (o.total || c.total) {
		section(wrap, 'По дням недели');
		const two = el('div', 'ptwo');
		if (o.total) {
			const a = el('div', null, '<span class="gray">Игра</span>');
			a.append(bars(o.weekdays.map((ms) => ms / 60_000), { color: ONLINE, labels: WD, fmt: (v, i) => `${WD[i]}: ${dur(v * 60_000)}` }));
			two.append(a);
		}
		if (c.total) {
			const b = el('div', null, '<span class="gray">Чат</span>');
			b.append(bars(c.weekdays, { color: CHAT, labels: WD, fmt: (v, i) => `${WD[i]}: ${v} ${plural(v, 'сообщение', 'сообщения', 'сообщений')}` }));
			two.append(b);
		}
		wrap.append(two);
		section(wrap, 'Календарь');
		wrap.append(calendar(s, worldsList));
	}

	// ---------- worlds ----------
	if (o.worlds.length) {
		section(wrap, 'Где ты проводишь время');
		wrap.append(rows(o.worlds.map(([w, ms]) => [wname(w), ms, worldColor(worldsList, w), `${fmtDur(ms)} · ${pct(ms / o.total)}`])));
		const first = Object.entries(o.firstVisit).sort((a, b) => a[1] - b[1]);
		if (first.length > 1) wrap.append(el('p', 'gray', 'Впервые: ' + first.map(([w, t]) => `${esc(wname(w))} — ${dateFmt.format(t)}`).join(' · ')));
	}

	// ---------- chat ----------
	if (c.total) {
		section(wrap, 'Твой чат');
		const where = [['Глобальный', c.global, '#FFAA00', `${c.global} · ${pct(c.global / c.total)}`]];
		for (const [w, n] of c.worlds) where.push([wname(w), n, worldColor(worldsList, w), `${n} · ${pct(n / c.total)}`]);
		wrap.append(rows(where.filter((x) => x[1])));
		wrap.append(tiles([
			[Math.round(c.avgLen), 'символов в среднем', `Всего ${num(c.chars)} символов, ${num(c.words)} слов`],
			[pct(c.questions / c.total), 'вопросов', `${c.questions} сообщений с «?»`],
			[pct(c.exclaims / c.total), 'восклицаний', `${c.exclaims} сообщений с «!»`],
			[pct(c.laughs / c.total), 'смеха', `${c.laughs} сообщений с «ахаха», «лол», «xd» и т.п.`],
			[pct(c.caps / c.total), 'КАПСОМ', `${c.caps} сообщений целиком большими буквами`],
			[num(c.activeDays), plural(c.activeDays, 'день в чате', 'дня в чате', 'дней в чате'), `Лучшая серия: ${c.streak.best} дн. подряд`],
		]));
		if (c.topWords.length) {
			section(wrap, 'Твои слова');
			const cloud = el('div', 'pwords');
			const max = c.topWords[0][1];
			for (const [w, n] of c.topWords) {
				const x = el('span', 'pword s' + Math.max(1, Math.ceil((n / max) * 3)), esc(w));
				x.dataset.tt = `«${w}» — ${n} ${plural(n, 'раз', 'раза', 'раз')}`;
				cloud.append(x);
			}
			if (c.topEmoji.length) cloud.append(el('span', 'pword s1 gray', c.topEmoji.map(([e, n]) => `${e}×${n}`).join(' ')));
			wrap.append(cloud);
		}
		const q = [quote('Первое сообщение', c.first), c.longest && c.longest.text !== c.first?.text ? quote('Самое длинное', { ...c.longest, ch: 'x', world: `${c.longest.text.length} символов` }) : null, c.last && c.total > 1 ? quote('Последнее', c.last) : null].filter(Boolean);
		if (q.length) {
			section(wrap, 'Цитатник');
			for (const x of q) wrap.append(x);
		}
	} else {
		section(wrap, 'Твой чат');
		wrap.append(el('p', 'gray', 'Пока мод слушал, ты ничего не писал в чат. Самое время начать!'));
	}

	// ---------- people ----------
	if (c.partners.length || c.mentions.total) {
		section(wrap, 'Люди');
		const two = el('div', 'ptwo');
		const people = (title, list, tt) => {
			const box = el('div', null, `<span class="gray">${title}</span>`);
			if (!list.length) box.append(el('div', 'gray', '—'));
			for (const [n, k] of list) {
				const r = el('div', 'pperson');
				r.dataset.tt = tt(n, k);
				r.append(head(null, n), el('span', null, `${esc(n)} <span class="gray">×${k}</span>`));
				box.append(r);
			}
			return box;
		};
		two.append(people('С кем ты общаешься', c.partners, (n, k) => `Вы ${k} ${plural(k, 'раз', 'раза', 'раз')} писали сразу друг за другом`));
		two.append(people(`Кто тебя упоминает (${c.mentions.total})`, c.mentions.top, (n, k) => `${n} упомянул тебя ${k} ${plural(k, 'раз', 'раза', 'раз')}`));
		wrap.append(two);
	}

	const fs = facts(s);
	if (fs.length) {
		section(wrap, 'Забавные факты');
		const ul = el('ul', 'pfacts');
		for (const f of fs) ul.append(el('li', null, esc(f)));
		wrap.append(ul);
	}

	wrap.append(el('p', 'gray center', `Статистика считается с ${s.dataStart ? dateFmt.format(s.dataStart) : 'запуска сайта'} и только по тому, что видели игроки с модом. Видна только тебе.`));
	body.append(wrap);
}
