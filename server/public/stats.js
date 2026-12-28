import { head } from './render.js';
import { wname } from './names.js';
import { renderOnline } from './online.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const num = (n) => new Intl.NumberFormat('ru-RU').format(n);

const PERIODS = [
	['day', 'Сутки'],
	['week', 'Неделя'],
	['month', 'Месяц'],
	['all', 'Всё время'],
];
const topState = { chat: 'all', period: 'all', q: '' };

export async function renderStats(body, status) {
	body.innerHTML = '<p class="center gray">Загрузка...</p>';
	let st;
	try {
		st = await fetch('/api/stats').then((r) => r.json());
	} catch {
		body.innerHTML = '<p class="center gray">Не удалось загрузить статистику</p>';
		return;
	}
	const t = st.totals;
	const wrap = document.createElement('div');
	wrap.className = 'stats-page';
	const since = t.since ? new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long' }).format(t.since) : '—';
	wrap.innerHTML = `
		<div class="cards">
			${card('Сообщений всего', num(t.messages))}
			${card('За сутки', num(t.today))}
			${card('В глобальном', num(t.global))}
			${card('В локальных', num(t.local))}
			${card('Писали в чат', num(t.writers))}
			${card('Писали за сутки', num(t.writersToday))}
			${card('Видели игроков', num(t.seenPlayers))}
			${card('С модом', num(status?.modUsers ?? 0))}
		</div>
		<p class="gray center">История ведётся с ${esc(since)}</p>
		<h3>Сообщения по дням</h3>
		<div class="chart" id="ch-daily"></div>
		<div class="legend"><span><i style="background:#60A5FA"></i>глобальный</span><span><i style="background:#E0E0E0"></i>локальный</span></div>
		<h3>Активность по часам</h3>
		<div class="chart" id="ch-hourly"></div>
		<div class="hours wide"><span>0</span><span>6</span><span>12</span><span>18</span><span>23</span></div>
		<h3>Онлайн</h3>
		<div id="online-stats"><p class="center gray">Загрузка...</p></div>
		<h3>Топ игроков по сообщениям</h3>
		<div class="top-controls">
			<button class="mc-btn" id="top-chat"></button>
			<button class="mc-btn" id="top-period"></button>
			<input class="mc-input" id="top-q" placeholder="только сообщения со словом или /regex/" value="${esc(topState.q)}">
		</div>
		<div class="top" id="top-list"></div>
		<h3>Где больше пишут</h3>
		<p class="gray">Главное — сколько сообщений приходит в чат за час. Считается только время, когда в мире был кто-то с модом, поэтому миры можно сравнивать честно. Справа для интереса: сколько пишет один игрок и какой там средний онлайн.</p>
		<div class="rates-table" id="rates-table"></div>
		<h3>Миры</h3>
		<div class="worlds-table" id="worlds-table"></div>
		<h3>Частые слова</h3>
		<div class="words">${st.words.map(([w, n]) => `<span class="word" data-w="${esc(w)}">${esc(w)} <span class="gray">${num(n)}</span></span>`).join('')}</div>`;
	body.textContent = '';
	body.append(wrap);

	renderOnline(wrap.querySelector('#online-stats'));

	// daily
	const days = Array.from({ length: st.days || 31 }, () => ({ global: 0, local: 0 }));
	for (const r of st.daily) if (days[r.d]) days[r.d][r.ch] = r.n;
	const maxDay = Math.max(1, ...days.map((d) => d.global + d.local));
	const dfmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' });
	wrap.querySelector('#ch-daily').innerHTML = days
		.map((d, i) => {
			const date = dfmt.format(st.dailyStart + i * 86400000);
			const g = (d.global / maxDay) * 100, l = (d.local / maxDay) * 100;
			return `<div class="col" title="${date}: глобальный ${d.global}, локальный ${d.local}"><b style="height:${l}%;background:#E0E0E0"></b><b style="height:${g}%;background:#60A5FA"></b></div>`;
		})
		.join('');

	// hourly in the viewer's timezone
	const hours = new Array(24).fill(0);
	for (const r of st.hourly) hours[new Date(r.t).getHours()] += r.n;
	const maxH = Math.max(1, ...hours);
	wrap.querySelector('#ch-hourly').innerHTML = hours
		.map((n, h) => `<div class="col" title="${h}:00–${h}:59 — ${num(n)}"><b style="height:${(n / maxH) * 100}%;background:#55FF55"></b></div>`)
		.join('');

	// worlds
	const byWorld = new Map();
	for (const r of st.worlds) {
		const w = byWorld.get(r.world) || { global: 0, local: 0 };
		w[r.ch] = r.n;
		byWorld.set(r.world, w);
	}
	wrap.querySelector('#worlds-table').innerHTML =
		'<span class="yellow">Мир</span><span class="yellow v">Локальный чат</span><span class="yellow v">В глобальный отсюда</span>' +
		[...byWorld]
			.sort((a, b) => b[1].local + b[1].global - a[1].local - a[1].global)
			.map(([w, c]) => `<span>${esc(w)}</span><span class="v">${num(c.local)}</span><span class="v">${num(c.global)}</span>`)
			.join('');

	// fair chat activity
	const fmt1 = (x) => (x >= 10 ? Math.round(x) : Math.round(x * 10) / 10).toLocaleString('ru-RU');
	const rates = (st.rates || []).filter((r) => r.hours > 0).sort((a, b) => b.perHour - a.perHour);
	wrap.querySelector('#rates-table').innerHTML =
		'<span class="yellow">Чат</span><span class="yellow v">Сообщений в час</span><span class="yellow v">Всего</span><span class="gray v">На игрока</span><span class="gray v">Онлайн</span><span class="gray v">Записано</span>' +
		rates.map((r) => {
			const few = r.hours < 1;
			const cls = few ? ' class="dim"' : '';
			const name = r.global ? 'Глобальный' : wname(r.name);
			const tip = few ? ' title="Записано меньше часа — цифры пока неточные"' : '';
			const sub = few ? ' dim' : ' gray';
			return `<span${cls}${tip}>${esc(name)}</span><span class="v main${few ? ' dim' : ''}">${fmt1(r.perHour)}</span><span class="v${few ? ' dim' : ''}" title="Всего сообщений в этом чате за всю историю">${num(r.total ?? r.messages)}</span><span class="v${sub}" title="Сообщений в час на одного игрока в этом мире">${fmt1(r.perPlayerHour)}</span><span class="v${sub}" title="Средний онлайн, пока мир записывался">${r.global ? '—' : fmt1(r.avgOnline)}</span><span class="v${sub}">${fmt1(r.hours)} ч</span>`;
		}).join('');

	for (const el of wrap.querySelectorAll('.word')) el.onclick = () => go(el.dataset.w);

	const chats = [['all', 'Все чаты'], ['g', 'Глобальный'], ['local', 'Все локальные']];
	for (const w of status?.worlds || []) {
		chats.push(['w:' + w.name, 'Локальный: ' + w.name]);
		chats.push(['from:' + w.name, 'Глобальный из: ' + w.name]);
	}
	const cycle = (id, list, key) => {
		const btn = wrap.querySelector(id);
		const label = () => (btn.textContent = (key === 'chat' ? 'Чат: ' : 'Период: ') + (list.find(([v]) => v === topState[key]) || list[0])[1]);
		label();
		btn.onclick = (e) => {
			const i = list.findIndex(([v]) => v === topState[key]);
			topState[key] = list[(i + (e.shiftKey ? list.length - 1 : 1)) % list.length][0];
			label();
			loadTop(wrap);
		};
	};
	cycle('#top-chat', chats, 'chat');
	cycle('#top-period', PERIODS, 'period');
	let timer;
	wrap.querySelector('#top-q').oninput = (e) => {
		clearTimeout(timer);
		timer = setTimeout(() => {
			topState.q = e.target.value.trim();
			loadTop(wrap);
		}, 300);
	};
	loadTop(wrap);
}

function card(label, value) {
	return `<div class="card"><div class="v">${value}</div><div class="gray">${esc(label)}</div></div>`;
}

function go(q) {
	history.pushState('', '', location.pathname);
	window.dispatchEvent(new HashChangeEvent('hashchange'));
	window.pepechatSearch(q);
}

async function loadTop(wrap) {
	const list = wrap.querySelector('#top-list');
	const p = new URLSearchParams({ chat: topState.chat, period: topState.period });
	if (topState.q) p.set('q', topState.q);
	let r;
	try {
		r = await fetch('/api/top?' + p).then((x) => x.json());
	} catch {
		return;
	}
	if (r.error) {
		list.innerHTML = '<p class="center gray">Неверный запрос</p>';
		return;
	}
	list.textContent = '';
	if (!r.top.length) {
		list.innerHTML = '<p class="center gray">Пока пусто</p>';
		return;
	}
	const max = r.top[0].n;
	r.top.forEach((row, i) => {
		const el = document.createElement('div');
		el.className = 'top-row';
		el.title = 'Показать сообщения';
		el.innerHTML = `<span class="rank">${i + 1}.</span><span class="nm"></span><span class="n">${num(row.n)}</span><i class="tb" style="width:${(row.n / max) * 100}%"></i>`;
		el.querySelector('.nm').append(head(row.skin, row.sender), row.sender);
		el.onclick = () => go('from:' + row.sender + (topState.q ? ' ' + topState.q : ''));
		list.append(el);
	});
}
