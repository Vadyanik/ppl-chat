import { renderComponent, renderInto, setLang, setEmoji, head } from './render.js';

const $ = (id) => document.getElementById(id);
const chat = $('chat');
const lines = $('lines');
const loader = $('loader');
const tooltip = $('tooltip');

const state = {
	status: null,
	selected: new Set(loadSelected()), // tokens: 'g', 'w:<world>'; empty = everything
	search: '',
	oldest: null,
	newest: 0,
	loadingOlder: false,
	reachedStart: false,
	ids: new Set(),
	gen: 0,
};

function loadSelected() {
	try {
		return JSON.parse(localStorage.getItem('pepechat.filters') || '[]');
	} catch {
		return [];
	}
}
function saveSelected() {
	try {
		localStorage.setItem('pepechat.filters', JSON.stringify([...state.selected]));
	} catch {}
}

function plural(n, one, few, many) {
	const m10 = n % 10, m100 = n % 100;
	if (m10 === 1 && m100 !== 11) return one;
	if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
	return many;
}

function esc(s) {
	return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

// ---------- filters ----------
function filterParam() {
	return [...state.selected].join(',');
}

function matches(m) {
	if (state.selected.size) {
		const ok = m.ch === 'global' ? state.selected.has('g') : state.selected.has('w:' + m.world);
		if (!ok) return false;
	}
	if (state.search) {
		const q = state.search.toLowerCase();
		if (!m.text.toLowerCase().includes(q) && (m.sender || '').toLowerCase() !== q) return false;
	}
	return true;
}

function renderTabs() {
	const st = state.status;
	const tabs = $('tabs');
	tabs.textContent = '';
	const mk = (label, token, live) => {
		const b = document.createElement('button');
		b.className = 'tab';
		if (token === null ? state.selected.size === 0 : state.selected.has(token)) b.classList.add('on');
		if (live !== undefined) {
			const d = document.createElement('i');
			d.className = 'dot' + (live ? ' live' : '');
			d.title = live ? 'Отслеживается' : 'Сейчас не отслеживается: нет игроков с модом';
			b.append(d);
		}
		b.append(label);
		b.onclick = () => {
			if (token === null) state.selected.clear();
			else if (state.selected.has(token)) state.selected.delete(token);
			else state.selected.add(token);
			saveSelected();
			renderTabs();
			reload();
		};
		tabs.append(b);
	};
	mk('Всё', null);
	mk('Глобальный', 'g', st ? st.globalTracked : undefined);
	for (const w of st ? st.worlds : []) mk(w.name, 'w:' + w.name, w.tracked);
}

// ---------- messages ----------
const timeFmt = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const dateFmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
const fullFmt = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long', timeStyle: 'medium' });

function dayKey(ts) {
	const d = new Date(ts);
	return d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate();
}

function multiWorld() {
	const worlds = [...state.selected].filter((t) => t.startsWith('w:'));
	return state.selected.size === 0 || worlds.length > 1 || (worlds.length === 1 && state.selected.has('g'));
}

function buildLine(m) {
	const line = document.createElement('div');
	line.className = 'line';
	line.dataset.id = m.id;
	line.dataset.day = dayKey(m.ts);
	line.dataset.k = stackKey(m);

	const t = document.createElement('span');
	t.className = 'time';
	t.textContent = '[' + timeFmt.format(m.ts) + '] ';
	t.title = fullFmt.format(m.ts);
	line.append(t);

	if (m.ch !== 'global' && m.world && multiWorld()) {
		const w = document.createElement('span');
		w.className = 'wtag';
		w.textContent = '[' + m.world + '] ';
		w.title = m.ch === 'local' ? 'Локальный чат мира' : 'Сообщение сервера в этом мире';
		line.append(w);
	}
	let json = m.json;
	if (m.ch === 'global' && m.world && !/^\s*\[Мир:/.test(m.text)) {
		// The player who reported it was in the same world as the sender, so the
		// server did not add the world prefix. Add it the way other worlds see it.
		const prefix = { text: '[Мир: ' + m.world + '] ', color: '#3B82F6' };
		let node;
		try { node = json ? JSON.parse(json) : m.text; } catch { node = m.text; }
		json = JSON.stringify({ text: '', extra: [prefix, node] });
	}
	const { el, tips } = renderComponent(json, m.text, { sender: m.sender, skin: m.skin, headFor: m.ch !== 'system' });
	line.append(el);
	line._tips = tips;
	return line;
}

function daySep(ts) {
	const d = document.createElement('div');
	d.className = 'day';
	d.textContent = '— ' + dateFmt.format(ts) + ' —';
	d.dataset.sep = dayKey(ts);
	return d;
}

function atBottom() {
	return chat.scrollHeight - chat.scrollTop - chat.clientHeight < 40;
}

function stackKey(m) {
	return m.ch + '|' + (m.world || '') + '|' + m.text;
}

/** Same text as the line right above: bump its "(xN)" instead of adding a line. */
function stackOnto(line, m) {
	if (!line || line.dataset.k !== stackKey(m)) return false;
	const n = (+line.dataset.n || 1) + 1;
	line.dataset.n = n;
	let st = line.querySelector(':scope > .stack');
	if (!st) {
		st = document.createElement('span');
		st.className = 'stack';
		line.append(st);
	}
	st.innerHTML = ' (x<b>' + n + '</b>)';
	return true;
}

function append(m, animate) {
	if (state.ids.has(m.id)) return;
	state.ids.add(m.id);
	const stick = atBottom();
	const last = lines.lastElementChild;
	if (last && +last.dataset.day === dayKey(m.ts) && stackOnto(last, m)) {
		const t = last.querySelector('.time');
		t.textContent = '[' + timeFmt.format(m.ts) + '] ';
		t.title = fullFmt.format(m.ts);
		state.newest = Math.max(state.newest, m.id);
		if (animate) {
			last.classList.remove('new');
			void last.offsetWidth;
			last.classList.add('new');
		}
		if (stick) chat.scrollTop = chat.scrollHeight;
		return;
	}
	const lastDay = last && (last.dataset.day || last.dataset.sep);
	if (!last || +lastDay !== dayKey(m.ts)) lines.append(daySep(m.ts));
	const el = buildLine(m);
	if (animate) el.classList.add('new');
	lines.append(el);
	state.newest = Math.max(state.newest, m.id);
	if (state.oldest === null) state.oldest = m.id;
	if (stick) chat.scrollTop = chat.scrollHeight;
	else if (animate) $('to-bottom').hidden = false;
}

function prepend(msgs) {
	// msgs oldest -> newest
	const before = chat.scrollHeight;
	const frag = document.createDocumentFragment();
	let prevDay = null;
	for (const m of msgs) {
		if (state.ids.has(m.id)) continue;
		state.ids.add(m.id);
		state.oldest = state.oldest === null ? m.id : Math.min(state.oldest, m.id);
		const dk = dayKey(m.ts);
		if (dk === prevDay && stackOnto(frag.lastChild, m)) {
			const t = frag.lastChild.querySelector('.time');
			t.textContent = '[' + timeFmt.format(m.ts) + '] ';
			continue;
		}
		if (dk !== prevDay) {
			frag.append(daySep(m.ts));
			prevDay = dk;
		}
		frag.append(buildLine(m));
	}
	// drop the old day separator if the first existing line continues the same day
	const first = lines.firstElementChild;
	if (first && first.dataset.sep && +first.dataset.sep === prevDay) first.remove();
	lines.prepend(frag);
	chat.scrollTop += chat.scrollHeight - before;
}

async function fetchMessages(extra) {
	const p = new URLSearchParams({ limit: '150', ...extra });
	const f = filterParam();
	if (f) p.set('f', f);
	if (state.search) p.set('q', state.search);
	const res = await fetch('/api/messages?' + p);
	if (!res.ok) throw new Error(res.status);
	return (await res.json()).messages;
}

async function reload() {
	const gen = ++state.gen;
	state.ids.clear();
	state.oldest = null;
	state.reachedStart = false;
	lines.textContent = '';
	loader.textContent = 'Загрузка...';
	try {
		const msgs = await fetchMessages({});
		if (gen !== state.gen) return;
		msgs.reverse();
		for (const m of msgs) append(m, false);
		if (msgs.length < 150) state.reachedStart = true;
		loader.textContent = state.reachedStart ? (msgs.length ? 'Начало истории' : '') : '';
		if (!msgs.length) {
			const e = document.createElement('div');
			e.className = 'empty';
			e.textContent = state.search ? 'Ничего не найдено' : 'Здесь пока нет сообщений';
			lines.append(e);
		}
		chat.scrollTop = chat.scrollHeight;
	} catch {
		if (gen === state.gen) loader.textContent = 'Не удалось загрузить сообщения';
	}
}

async function loadOlder() {
	if (state.loadingOlder || state.reachedStart || state.oldest === null) return;
	state.loadingOlder = true;
	const gen = state.gen;
	loader.textContent = 'Загрузка...';
	try {
		const msgs = await fetchMessages({ before: String(state.oldest) });
		if (gen !== state.gen) return;
		if (msgs.length < 150) state.reachedStart = true;
		prepend(msgs.reverse());
		loader.textContent = state.reachedStart ? 'Начало истории' : '';
	} catch {
		loader.textContent = '';
	} finally {
		state.loadingOlder = false;
	}
}

chat.addEventListener('scroll', () => {
	if (chat.scrollTop < 300) loadOlder();
	if (atBottom()) $('to-bottom').hidden = true;
});
$('to-bottom').onclick = () => {
	chat.scrollTop = chat.scrollHeight;
	$('to-bottom').hidden = true;
};

let searchTimer;
$('search').addEventListener('input', (e) => {
	clearTimeout(searchTimer);
	searchTimer = setTimeout(() => {
		state.search = e.target.value.trim();
		reload();
	}, 300);
});

// ---------- status ----------
function renderStatus() {
	const st = state.status;
	if (!st) return;
	$('stats').innerHTML =
		`Мод установлен у <b>${st.modUsers}</b> ${plural(st.modUsers, 'игрока', 'игроков', 'игроков')}` +
		` · сейчас онлайн с модом: <b>${st.modOnline}</b>`;
	const banner = $('banner');
	if (!st.globalTracked) {
		banner.hidden = false;
		banner.innerHTML =
			'Сейчас на сервере нет никого с модом — ни глобальный чат, ни миры не отслеживаются. ' +
			'Хочешь помочь? <a href="#download">Установи мод</a>!';
	} else {
		banner.hidden = true;
	}
	renderTabs();
	if (!$('screen-online').hidden) renderOnline();
	if (!$('screen-download').hidden) renderDownload();
}

function renderOnline() {
	const st = state.status;
	const body = $('online-body');
	body.textContent = '';
	if (!st || !st.worlds.length) {
		body.innerHTML = '<p class="untracked">Пока не известно ни одного мира</p>';
		return;
	}
	const worlds = [...st.worlds].sort((a, b) => b.tracked - a.tracked);
	for (const w of worlds) {
		const block = document.createElement('div');
		block.className = 'world-block';
		const title = document.createElement('div');
		title.className = 'world-title';
		title.innerHTML = esc(w.name) + (w.tracked ? ` <span class="n">(${w.players.length})</span>` : '');
		block.append(title);
		if (!w.tracked) {
			const u = document.createElement('div');
			u.className = 'untracked';
			u.textContent = 'Не отслеживается — сейчас в этом мире нет игроков с модом';
			block.append(u);
		} else {
			const list = document.createElement('div');
			list.className = 'tablist';
			for (const p of w.players) {
				const e = document.createElement('div');
				e.className = 'entry';
				e.append(head(p.skin, p.name));
				const tips = renderInto(e, p.display || p.name);
				e._tips = tips;
				list.append(e);
			}
			block.append(list);
		}
		body.append(block);
	}
}

function renderDownload() {
	const st = state.status;
	const v = st?.release?.version;
	const body = $('download-body');
	body.innerHTML = `
		<p class="center yellow">PepeChat — мод, который пересылает чат PepeLand на этот сайт.</p>
		<div class="dl-big">${
			v
				? `<a class="mc-btn wide" href="/download">Скачать PepeChat ${esc(v)}</a>`
				: `<button class="mc-btn wide" disabled>Скоро будет</button>`
		}</div>
		<p>Как установить:</p>
		<p class="gray">1. Нужен Minecraft 26.3 с Fabric Loader и Fabric API.<br>2. Положи скачанный .jar в папку <span class="green">mods</span>.<br>3. Заходи на PepeLand — всё работает само.</p>
		<p>Мод ничего не меняет в игре: ни кнопок, ни настроек. Иногда он может написать тебе в чат (видишь только ты), что вышла новая версия.</p>
		<p class="gray">Личные сообщения и личные уведомления никуда не отправляются. На сайте не видно, у кого установлен мод — только общее число.</p>
		<p class="center gray"><a href="https://github.com/Vadyanik/ppl-chat" target="_blank" rel="noopener">Исходный код на GitHub</a></p>`;
}

// ---------- screens ----------
function openFromHash() {
	const h = location.hash;
	$('screen-online').hidden = h !== '#online';
	$('screen-download').hidden = h !== '#download';
	if (h === '#online') renderOnline();
	if (h === '#download') renderDownload();
}
window.addEventListener('hashchange', openFromHash);
$('btn-online').onclick = () => (location.hash = '#online');
for (const b of document.querySelectorAll('[data-close]')) {
	b.onclick = () => history.pushState('', '', location.pathname + location.search) || openFromHash();
}
document.addEventListener('keydown', (e) => {
	if (e.key === 'Escape' && location.hash) {
		history.pushState('', '', location.pathname + location.search);
		openFromHash();
	}
});

// ---------- tooltips ----------
let tipTarget = null;
document.addEventListener('mouseover', (e) => {
	const t = e.target.closest('[data-tip]');
	if (t === tipTarget) return;
	tipTarget = t;
	if (!t) {
		tooltip.hidden = true;
		return;
	}
	const owner = t.closest('.line, .entry');
	const tip = owner && owner._tips && owner._tips[+t.dataset.tip];
	if (tip == null) {
		tooltip.hidden = true;
		return;
	}
	tooltip.textContent = '';
	const inner = document.createElement('div');
	inner.className = 'ti';
	renderInto(inner, tip);
	tooltip.append(inner);
	tooltip.hidden = false;
});
document.addEventListener('mousemove', (e) => {
	if (tooltip.hidden) return;
	const pad = 12;
	let x = e.clientX + pad, y = e.clientY - 4;
	const r = tooltip.getBoundingClientRect();
	if (x + r.width > innerWidth - 4) x = Math.max(4, e.clientX - pad - r.width);
	if (y + r.height > innerHeight - 4) y = Math.max(4, innerHeight - 4 - r.height);
	tooltip.style.left = x + 'px';
	tooltip.style.top = y + 'px';
});

// ---------- live updates ----------
function connect() {
	const es = new EventSource('/api/stream');
	es.addEventListener('msg', (e) => {
		const m = JSON.parse(e.data);
		if (matches(m)) {
			const empty = lines.querySelector('.empty');
			if (empty) empty.remove();
			append(m, true);
		}
	});
	es.addEventListener('status', (e) => {
		state.status = JSON.parse(e.data);
		renderStatus();
	});
	let wasOpen = false;
	es.onopen = () => {
		if (wasOpen) catchUp();
		wasOpen = true;
	};
}

async function catchUp() {
	if (!state.newest) return;
	try {
		const msgs = await fetchMessages({ after: String(state.newest), limit: '300' });
		for (const m of msgs) append(m, true);
	} catch {}
}

// ---------- boot ----------
(async () => {
	const [lang, emoji, status] = await Promise.all([
		fetch('/assets/lang.json').then((r) => r.json()).catch(() => ({})),
		fetch('/api/emoji').then((r) => r.json()).catch(() => ({})),
		fetch('/api/status').then((r) => r.json()).catch(() => null),
	]);
	setLang(lang);
	setEmoji(emoji);
	state.status = status;
	renderStatus();
	renderTabs();
	openFromHash();
	await reload();
	connect();
})();
