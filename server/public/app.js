import { renderComponent, renderInto, setLang, setEmoji, head } from './render.js';
import { renderHistory } from './history.js';
import { renderStats } from './stats.js';
import { renderProfile } from './profile.js';
import { wname, shortPrefix, setShortNames } from './names.js';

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
	if (m.ch === 'join' && !prefs.joins) return false;
	if (state.selected.size) {
		const globalish = m.ch === 'global' || m.ch === 'join' || ((m.ch === 'track' || m.ch === 'system') && !m.world);
		const ok = globalish ? state.selected.has('g') : state.selected.has('w:' + m.world);
		if (!ok) return false;
	}
	// complex searches are evaluated on the server; live lines are only added to plain views
	return !state.search;
}

// Tabs are switches: each chat is on or off. Empty selection = everything (new worlds included),
// {'none'} = nothing.
function renderTabs() {
	const st = state.status;
	const tabs = $('tabs');
	tabs.textContent = '';
	const all = ['g', ...(st ? st.worlds : []).map((w) => 'w:' + w.name)];
	const isOn = (t) => state.selected.size === 0 || state.selected.has(t);
	const allOn = all.every(isOn);
	const anyOn = all.some(isOn);
	const set = (tokens) => {
		state.selected = tokens.length === all.length ? new Set() : new Set(tokens.length ? tokens : ['none']);
		saveSelected();
		renderTabs();
		reload();
	};
	const mk = (label, token, mods) => {
		const b = document.createElement('button');
		const on = token === null ? allOn : isOn(token);
		b.className = 'tab' + (on ? ' on' : '') + (token === null && !allOn && anyOn ? ' some' : '');
		b.setAttribute('role', 'switch');
		b.setAttribute('aria-checked', String(on));
		b.title = token === null
			? (allOn ? 'Нажми, чтобы выключить все чаты' : 'Нажми, чтобы включить все чаты')
			: (on ? 'Включено — нажми, чтобы скрыть этот чат' : 'Выключено — нажми, чтобы показать этот чат');
		const box = document.createElement('span');
		box.className = 'box';
		b.append(box);
		if (mods > 0) {
			// green number: how many players with the mod are there; nothing when nobody is
			const d = document.createElement('i');
			d.className = 'mods';
			d.textContent = mods;
			d.title = 'Отслеживается: игроков с модом — ' + mods;
			b.append(d);
		}
		b.append(label);
		b.onclick = () => {
			if (token === null) return set(allOn ? [] : all);
			const cur = all.filter(isOn);
			set(on ? cur.filter((t) => t !== token) : [...cur, token]);
		};
		tabs.append(b);
	};
	mk('Все чаты', null);
	mk('Глобальный', 'g', st ? st.modOnline : undefined);
	for (const w of st ? st.worlds : []) mk(wname(w.name), 'w:' + w.name, w.mods);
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

function trackLine(m) {
	const d = document.createElement('div');
	d.className = 'day track ' + (m.text === 'start' ? 'on' : 'off');
	d.dataset.id = m.id;
	d.dataset.day = dayKey(m.ts);
	const when = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(m.ts);
	const where = m.world ? wname(m.world) : 'Глобальный чат';
	d.textContent =
		'— ' + when + ' · ' + where + ': ' +
		(m.text === 'start' ? 'появился игрок с модом, чат снова записывается' : 'никого с модом, с этого момента чат не записывается') + ' —';
	return d;
}

function buildLine(m) {
	if (m.ch === 'track') return trackLine(m);
	const line = document.createElement('div');
	line.className = 'line' + (m.hidden ? ' hidden-msg' : '') + (m.ch === 'join' ? ' join-line' : '');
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
		w.textContent = '[' + wname(m.world) + '] ';
		w.title = m.world;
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
	const { el, tips } = renderComponent(shortPrefix(json), shortPrefix(m.text), { sender: m.sender, skin: m.skin, headFor: m.ch !== 'system' && m.ch !== 'join' });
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
	if (!prefs.stack || !line || line.dataset.k !== stackKey(m)) return false;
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
	if (account.admin && showHidden()) p.set('hidden', '1');
	if (prefs.joins) p.set('joins', '1');
	const res = await fetch('/api/messages?' + p);
	const j = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(j.error || 'Ошибка ' + res.status);
	return j.messages;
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
			e.textContent = state.selected.has('none') ? 'Все чаты выключены — включи нужные переключателями сверху' : state.search ? 'Ничего не найдено' : 'Здесь пока нет сообщений';
			lines.append(e);
		}
		chat.scrollTop = chat.scrollHeight;
	} catch (e) {
		if (gen === state.gen) loader.textContent = e.message || 'Не удалось загрузить сообщения';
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
		` · сейчас онлайн с модом: <b>${st.modOnline}</b>` +
		` · смотрят сайт: <b>${st.viewers ?? 1}</b>`;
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
	$('online-title').textContent = prefs.onlineMerged ? 'Онлайн' : 'Онлайн по мирам';
	$('online-mode').textContent = 'Вид: ' + (prefs.onlineMerged ? 'Общий' : 'По мирам');
	if (!st || !st.worlds.length) {
		body.innerHTML = '<p class="untracked">Пока не известно ни одного мира</p>';
		return;
	}
	const worlds = [...st.worlds].sort((a, b) => b.tracked - a.tracked);
	const entry = (p, world) => {
		const e = document.createElement('div');
		e.className = 'entry';
		if (world) e.title = world;
		e.append(head(p.skin, p.name));
		e._tips = renderInto(e, p.display || p.name);
		return e;
	};
	if (prefs.onlineMerged) {
		const tracked = worlds.filter((w) => w.tracked);
		const players = tracked
			.flatMap((w) => w.players.map((p) => [p, wname(w.name)]))
			.sort((a, b) => a[0].name.localeCompare(b[0].name, 'en', { sensitivity: 'base' }));
		const block = document.createElement('div');
		block.className = 'world-block';
		const title = document.createElement('div');
		title.className = 'world-title';
		title.innerHTML = `Все игроки <span class="n">(${players.length})</span>`;
		block.append(title);
		if (players.length) {
			const list = document.createElement('div');
			list.className = 'tablist';
			for (const [p, world] of players) list.append(entry(p, world));
			block.append(list);
		}
		const untracked = worlds.filter((w) => !w.tracked).map((w) => wname(w.name));
		if (untracked.length || !players.length) {
			const u = document.createElement('div');
			u.className = 'untracked';
			u.textContent = untracked.length
				? 'Не отслеживаются (нет игроков с модом): ' + untracked.join(', ')
				: 'Сейчас никого не видно';
			block.append(u);
		}
		body.append(block);
		return;
	}
	for (const w of worlds) {
		const block = document.createElement('div');
		block.className = 'world-block';
		const title = document.createElement('div');
		title.className = 'world-title';
		title.innerHTML = esc(wname(w.name)) + (w.tracked ? ` <span class="n">(${w.players.length})</span>` : '');
		block.append(title);
		if (!w.tracked) {
			const u = document.createElement('div');
			u.className = 'untracked';
			u.textContent = 'Не отслеживается — сейчас в этом мире нет игроков с модом';
			block.append(u);
		} else {
			const list = document.createElement('div');
			list.className = 'tablist';
			for (const p of w.players) list.append(entry(p));
			block.append(list);
		}
		body.append(block);
	}
}

let changelogCache = null;
async function loadChangelog() {
	try {
		changelogCache ||= await fetch('/api/changelog').then((r) => r.json());
	} catch {
		changelogCache = null;
	}
	const box = $('changelog');
	if (!box) return;
	const notes = changelogCache?.notes || [];
	if (!notes.length) {
		box.innerHTML = '<p class="gray">Пока пусто</p>';
		return;
	}
	const fmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
	// what the site last saw this player's mod report, if they are logged in
	const mine = account.modVersion;
	const cmpV = (a, b) => {
		const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
		for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
		return 0;
	};
	const newer = mine ? notes.filter((n) => cmpV(n.version, mine) > 0) : [];
	let head = '';
	if (mine) {
		const loud = newer.filter((n) => !n.silent).length;
		head = `<p class="cl-mine">У тебя установлена <span class="green">${esc(mine)}</span>. ` + (newer.length
			? `С тех пор ${newer.length === 1 ? 'вышла 1 версия' : `вышло ${newer.length} ${newer.length < 5 ? 'версии' : 'версий'}`}${loud ? '' : ' (только тихие, обновляться не обязательно)'} — они отмечены ниже.`
			: notes.length && cmpV(mine, notes[0].version) > 0 ? 'Это тестовая сборка, она новее последнего релиза.' : 'Это последняя версия.') + '</p>';
	} else if (account.name) {
		head = '<p class="gray">Сайт ещё не видел мод на твоём аккаунте.</p>';
	} else {
		head = '<p class="gray">Войди на сайте, и здесь будет видно, какая версия у тебя и что вышло после неё.</p>';
	}
	box.innerHTML = head + notes.map((n) => {
		const isNew = mine && cmpV(n.version, mine) > 0;
		const isMine = mine && cmpV(n.version, mine) === 0;
		const items = n.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
			.map((l) => `<li>${esc(l.replace(/^[-*•]\s*/, '')).replace(/`([^`]+)`/g, '<span class="cmd">$1</span>')}</li>`).join('');
		return `<div class="cl-entry${isNew ? ' cl-new' : ''}${mine && !isNew ? ' cl-old' : ''}">
			<div class="cl-head"><span class="green">${esc(n.version)}</span>${isNew ? ' <span class="yellow">новое для тебя</span>' : ''}${isMine ? ' <span class="yellow">← у тебя</span>' : ''}${n.silent ? ' <span class="cl-tag" title="Тихая версия: маленькое необязательное обновление, мод о нём не напоминает">тихая</span>' : ''}${n.published ? ` <span class="gray">· ${fmt.format(new Date(n.published))}</span>` : ''}</div>
			${items ? `<ul>${items}</ul>` : '<p class="gray">Без описания</p>'}
		</div>`;
	}).join('');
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
		<p>Мод почти ничего не меняет в игре. Он показывает в табе, сколько в мире игроков с модом, и по желанию — чаты других миров (команда <span class="cmd">/pepechat pc</span>). Иногда пишет тебе в чат (видишь только ты), что вышла новая версия.</p>
		<p class="gray">Личные сообщения и личные уведомления никуда не отправляются. На сайте не видно, у кого установлен мод — только общее число.</p>
		<p class="center gray"><a href="https://github.com/Vadyanik/ppl-chat" target="_blank" rel="noopener">Исходный код на GitHub</a></p>
		<p class="yellow">Что нового</p>
		<div class="changelog" id="changelog"><p class="gray">Загрузка...</p></div>`;
	loadChangelog();
}

// ---------- settings ----------
// on/off view preferences, stored per browser
const PREF_DEFAULTS = { time: true, stack: true, onlineMerged: false, joins: false, longNames: false };
const prefs = {};
for (const [k, def] of Object.entries(PREF_DEFAULTS)) {
	let v = null;
	try {
		v = localStorage.getItem('pepechat.' + k);
	} catch {}
	prefs[k] = v === null ? def : v === '1';
}
function setPref(k, v) {
	prefs[k] = v;
	try {
		localStorage.setItem('pepechat.' + k, v ? '1' : '0');
	} catch {}
	applyPrefs();
}
function applyPrefs() {
	document.body.classList.toggle('no-time', !prefs.time);
	setShortNames(!prefs.longNames);
}
applyPrefs();

const EMOJI_PACKS = [
	['twemoji9', 'Pixel Twemoji 9x'],
	['twemoji18', 'Pixel Twemoji 18x'],
	['off', 'Выкл'],
];
function emojiPref() {
	try {
		const v = localStorage.getItem('pepechat.emoji');
		if (EMOJI_PACKS.some(([id]) => id === v)) return v;
	} catch {}
	return 'twemoji9';
}
const emojiCache = {};
function getPack(id) {
	if (id === 'off') return Promise.resolve(null);
	return (emojiCache[id] ||= fetch('/api/emoji?pack=' + id).then((r) => r.json()).catch(() => null));
}
async function applyEmoji() {
	const [tw, ppl] = await Promise.all([getPack(emojiPref()), getPack('pepeland')]);
	setEmoji(tw, ppl);
}
function showHidden() {
	try {
		return localStorage.getItem('pepechat.hidden') === '1';
	} catch {
		return false;
	}
}
function renderSettings() {
	const cur = EMOJI_PACKS.find(([id]) => id === emojiPref());
	$('opt-emoji').textContent = 'Эмодзи: ' + cur[1];
	$('opt-time').textContent = 'Время сообщений: ' + (prefs.time ? 'Показывать' : 'Скрыть');
	$('opt-stack').textContent = 'Объединять повторы (xN): ' + (prefs.stack ? 'Да' : 'Нет');
	$('opt-silent').textContent = account.name
		? 'Напоминать о тихих версиях: ' + (account.silentUpdates ? 'Да' : 'Нет')
		: 'Войди, чтобы настроить уведомления мода';
	renderFeedWorlds();
	$('opt-names').textContent = 'Названия миров: ' + (prefs.longNames ? 'Полные' : 'Короткие (МП1, МР1...)');
	$('opt-joins').textContent = 'Входы и выходы игроков: ' + (prefs.joins ? 'Показывать' : 'Скрыть');
	$('opt-online').textContent = 'Онлайн: ' + (prefs.onlineMerged ? 'Общий список' : 'По мирам');
	$('set-admin').hidden = !account.admin;
	$('opt-hidden').textContent = 'Неподтверждённые сообщения: ' + (showHidden() ? 'Показывать' : 'Нет');
}
$('opt-time').onclick = () => {
	setPref('time', !prefs.time);
	renderSettings();
};
function renderFeedWorlds() {
	const box = $('opt-feed');
	box.textContent = '';
	if (!account.name) {
		box.innerHTML = '<span class="gray">Войди на сайте, чтобы выбрать миры</span>';
		return;
	}
	if (!account.feedWorlds) {
		box.innerHTML = '<span class="gray">Это работает только с модом PepeChat: сайт ещё не видел его на твоём аккаунте</span>';
		return;
	}
	for (const w of account.feedWorlds) {
		const b = document.createElement('button');
		b.className = 'mc-btn' + (w.on ? ' on' : '');
		b.textContent = (w.on ? '✔ ' : '') + wname(w.name);
		b.title = w.name + (w.on ? ' — включён' : ' — выключен');
		b.onclick = async () => {
			const list = account.feedWorlds.filter((x) => (x.name === w.name ? !x.on : x.on)).map((x) => x.name);
			try {
				const r = await fetch('/api/me/prefs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ feedWorlds: list }) });
				if (r.ok) account.feedWorlds = (await r.json()).feedWorlds;
			} catch {}
			renderFeedWorlds();
		};
		box.append(b);
	}
}
$('opt-silent').onclick = async () => {
	if (!account.name) return (location.hash = '#account');
	try {
		const r = await fetch('/api/me/prefs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ silentUpdates: !account.silentUpdates }) });
		if (r.ok) account.silentUpdates = !!(await r.json()).silentUpdates;
	} catch {}
	renderSettings();
};
$('opt-names').onclick = () => {
	setPref('longNames', !prefs.longNames);
	renderSettings();
	renderTabs();
	reload();
};
$('opt-joins').onclick = () => {
	setPref('joins', !prefs.joins);
	renderSettings();
	reload();
};
$('opt-stack').onclick = () => {
	setPref('stack', !prefs.stack);
	renderSettings();
	reload();
};
const toggleOnlineMode = () => {
	setPref('onlineMerged', !prefs.onlineMerged);
	renderSettings();
	if (!$('screen-online').hidden) renderOnline();
};
$('opt-online').onclick = toggleOnlineMode;
$('online-mode').onclick = toggleOnlineMode;
$('opt-hidden').onclick = () => {
	try {
		localStorage.setItem('pepechat.hidden', showHidden() ? '0' : '1');
	} catch {}
	renderSettings();
	reload();
};
$('opt-emoji').onclick = async () => {
	const i = EMOJI_PACKS.findIndex(([id]) => id === emojiPref());
	try {
		localStorage.setItem('pepechat.emoji', EMOJI_PACKS[(i + 1) % EMOJI_PACKS.length][0]);
	} catch {}
	renderSettings();
	await applyEmoji();
	reload();
};

// ---------- account ----------
const account = { name: null, num: null, silentUpdates: false, pending: null, poll: null, admin: false, upToDate: false };

async function loadMe() {
	try {
		const me = await fetch('/api/me').then((r) => r.json());
		account.name = me.name;
		account.num = me.num || null;
		account.modVersion = me.modVersion || null;
		account.silentUpdates = !!me.silentUpdates;
		account.feedWorlds = me.feedWorlds || null;
		account.admin = !!me.admin;
		account.upToDate = !!me.upToDate;
		account.pending = me.pending || null;
		account.access = me.access || null;
	} catch {}
	$('btn-account').textContent = account.name || 'Войти';
	$('btn-admin').hidden = !account.admin;
	// no need to nag someone who surely runs the latest mod
	$('btn-download').hidden = account.upToDate;
	if (account.pending && !account.name) startPoll();
}

function startPoll() {
	clearInterval(account.poll);
	account.poll = setInterval(async () => {
		try {
			const r = await fetch('/api/web/poll', { method: 'POST' }).then((x) => x.json());
			if (r.worlds && account.pending) {
				account.pending.worlds = r.worlds;
				renderChatWorlds();
			}
			if (r.state === 'ok') {
				clearInterval(account.poll);
				account.pending = null;
				await loadMe();
				if (account.access && account.access.ok && document.body.classList.contains('gated')) return location.reload();
				renderAccount();
				renderGate();
			} else if (r.state === 'expired') {
				clearInterval(account.poll);
				account.pending = null;
				renderAccount();
			}
		} catch {}
	}, 2000);
}

function renderChatWorlds() {
	const el = $('chat-worlds');
	if (!el || !account.pending) return;
	const ws = account.pending.worlds || [];
	el.textContent = ws.length ? ws.map(wname).join(', ') : 'сейчас нигде — подожди, пока кто-то с модом зайдёт на сервер';
	el.className = 'center ' + (ws.length ? 'green' : 'gray');
}

async function renderAccount() {
	const body = $('account-body');
	const buttons = $('account-buttons');
	if (!account.name) {
		$('account-title').textContent = 'Вход через Minecraft';
		buttons.innerHTML = '<button class="mc-btn wide" data-close>Отмена</button>';
		bindClose();
		if (!account.pending) {
			body.innerHTML = `
				<p class="center">Привяжи свой Minecraft-аккаунт, чтобы видеть свою историю онлайна.</p>
				<div class="login-row"><input class="mc-input" id="login-name" placeholder="Твой ник" maxlength="20" autocomplete="username" spellcheck="false"><button class="mc-btn" id="login-go">Получить код</button></div>
				<p class="gray center">Свою статистику видишь только ты. Чужую историю онлайна на сайте посмотреть нельзя.</p>`;
			const go = async () => {
				const name = $('login-name').value.trim();
				if (!/^[A-Za-z0-9_]{1,20}$/.test(name)) return;
				const r = await fetch('/api/web/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
				if (!r.ok) return;
				const j = await r.json();
				account.pending = { code: j.code, chatCode: j.chatCode, worlds: j.worlds || [], name, expires: j.expires };
				startPoll();
				renderAccount();
			};
			$('login-go').onclick = go;
			$('login-name').addEventListener('keydown', (e) => {
				if (e.key === 'Enter') go();
			});
			$('login-name').focus();
			return;
		}
		const pd = account.pending;
		body.innerHTML = `
			<p class="center">Код для <span class="green">${esc(pd.name)}</span>:</p>
			<div class="code">${esc(pd.code)}</div>
			<p>Зайди на PepeLand с аккаунта <span class="green">${esc(pd.name)}</span> и введи в чат:<br><span class="cmd">/pepechat login ${esc(pd.code)}</span></p>
			<p class="gray">Это команда мода PepeChat: в чат сервера она не отправляется. Мода нет? <a class="green" href="#download">Скачай его</a>.</p>
			<p class="center gray" id="login-left"></p>
			${pd.chatCode ? `<div class="chat-login">
				<p class="center"><button class="mc-btn" id="chat-login-toggle">Нет мода? Войти через чат</button></p>
				<div id="chat-login" hidden>
					<p class="yellow">Это запасной способ, и мы очень просим им не пользоваться без нужды: он немного засоряет чат сервера. Лучше <a class="green" href="#download">скачай мод</a> и войди командой выше — так правильно и надёжно.</p>
					<p>Если всё же без мода: зайди в любой из этих миров и напиши в чат с ника <span class="green">${esc(pd.name)}</span> вот это сообщение (регистр и знаки препинания не важны):</p>
					<div class="phrase">${esc(pd.chatCode)}</div>
					<p>Игроки с модом сейчас есть в мирах:</p>
					<p class="center green" id="chat-worlds"></p>
					<p class="gray">Сообщение должен увидеть кто-то с модом, поэтому подходит только мир из списка (или глобальный чат). На сайте это сообщение не появится.</p>
				</div>
			</div>` : ''}`;
		if (pd.chatCode) {
			$('chat-login-toggle').onclick = () => {
				$('chat-login').hidden = false;
				$('chat-login-toggle').hidden = true;
			};
			renderChatWorlds();
		}
		const tick = () => {
			const left = Math.max(0, pd.expires - Date.now());
			const el = $('login-left');
			if (!el || account.pending !== pd) return;
			el.textContent = left ? `Код действует ещё ${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}` : 'Код истёк';
			if (left) setTimeout(tick, 1000);
		};
		tick();
		return;
	}

	$('account-title').textContent = 'Мой онлайн';
	buttons.innerHTML = '<button class="mc-btn" id="logout">Выйти</button><button class="mc-btn wide" data-close>Готово</button>';
	bindClose();
	$('logout').onclick = async () => {
		await fetch('/api/web/logout', { method: 'POST' });
		await loadMe();
		renderAccount();
		reload();
	};
	body.innerHTML = '<p class="center gray">Загрузка...</p>';
	const get = (u) => fetch(u).then((r) => (r.ok ? r.json() : Promise.reject()));
	const [h, s] = await Promise.all([
		get('/api/me/history').catch(() => null),
		get('/api/me/stats?tz=' + -new Date().getTimezoneOffset()).catch(() => null),
	]);
	if (!h && !s) {
		body.innerHTML = '<p class="center gray">Не удалось загрузить статистику</p>';
		return;
	}
	body.textContent = '';
	const statsBox = document.createElement('div');
	const histBox = document.createElement('div');
	body.append(statsBox, histBox);
	if (s) {
		try {
			renderProfile(statsBox, s, h ? h.worlds : (state.status?.worlds || []));
		} catch (e) {
			console.error(e);
		}
	}
	if (h) renderHistory(histBox, h);
}

// ---------- screens ----------
function openFromHash() {
	const h = location.hash;
	$('screen-online').hidden = h !== '#online';
	$('screen-download').hidden = h !== '#download';
	$('screen-settings').hidden = h !== '#settings';
	$('screen-account').hidden = h !== '#account';
	$('screen-stats').hidden = h !== '#stats';
	$('screen-search').hidden = h !== '#search';
	if (h === '#stats') renderStats($('stats-body'), state.status);
	if (h === '#search') renderSearchHelp();
	if (h === '#account') renderAccount();
	if (h === '#settings') renderSettings();
	if (h === '#online') renderOnline();
	if (h === '#download') renderDownload();
}
window.addEventListener('hashchange', openFromHash);
$('btn-online').onclick = () => (location.hash = '#online');
function bindClose() {
	for (const b of document.querySelectorAll('[data-close]')) {
		b.onclick = () => history.pushState('', '', location.pathname + location.search) || openFromHash();
	}
}
bindClose();
// Holding Tab shows the online list like in the game; a quick press still moves focus as usual.
const TAB_HOLD_MS = 250;
let tabTimer = null;
let tabPeek = false;
function endTabPeek() {
	clearTimeout(tabTimer);
	tabTimer = null;
	if (!tabPeek) return;
	tabPeek = false;
	if (location.hash !== '#online') $('screen-online').hidden = true;
}
document.addEventListener('keydown', (e) => {
	if (e.key !== 'Tab' || e.ctrlKey || e.altKey || e.metaKey) return;
	if (e.repeat) {
		// don't cycle focus through the page while the key is held
		if (tabTimer || tabPeek) e.preventDefault();
		return;
	}
	if (location.hash) return; // another screen is open
	clearTimeout(tabTimer);
	tabTimer = setTimeout(() => {
		tabTimer = null;
		if (location.hash) return;
		tabPeek = true;
		$('screen-online').hidden = false;
		renderOnline();
	}, TAB_HOLD_MS);
});
document.addEventListener('keyup', (e) => {
	if (e.key === 'Tab') endTabPeek();
});
window.addEventListener('blur', endTabPeek);
document.addEventListener('keydown', (e) => {
	if (e.key === 'Escape' && location.hash) {
		history.pushState('', '', location.pathname + location.search);
		openFromHash();
	}
});

// ---------- search builder ----------
function setSearch(q) {
	$('search').value = q;
	state.search = q.trim();
	reload();
}
function quote(v) {
	return /\s/.test(v) ? '"' + v.replace(/"/g, '') + '"' : v;
}
function renderSearchHelp() {
	const worldOpts = [['', 'любой'], ...(state.status?.worlds || []).map((w) => [w.name, wname(w.name)])];
	const chOpts = [['', 'любой'], ['global', 'глобальный'], ['local', 'локальный'], ['system', 'сервер']];
	$('search-body').innerHTML = `
		<div class="form">
			<label>Текст<input class="mc-input" id="sb-text" placeholder="слова через пробел"></label>
			<label>Без слов<input class="mc-input" id="sb-not" placeholder="эти слова исключить"></label>
			<label>RegEx<input class="mc-input" id="sb-re" placeholder="например ^продам.*алм"></label>
			<label>Ник<input class="mc-input" id="sb-from" placeholder="несколько через пробел"></label>
			<label>Мир<button class="mc-btn" id="sb-world" data-v=""></button></label>
			<label>Чат<button class="mc-btn" id="sb-ch" data-v=""></button></label>
			<label>С даты<input class="mc-input" id="sb-after" placeholder="ГГГГ-ММ-ДД" maxlength="10"></label>
			<label>По дату<input class="mc-input" id="sb-before" placeholder="ГГГГ-ММ-ДД" maxlength="10"></label>
		</div>
		<div class="dl-big"><button class="mc-btn wide" id="sb-go">Искать</button></div>
		<p class="yellow">Можно писать и прямо в строку поиска:</p>
		<p class="gray"><span class="cmd">слово</span> — все слова должны быть в сообщении<br>
		<span class="cmd">"точная фраза"</span> · <span class="cmd">-слово</span> — исключить<br>
		<span class="cmd">/регулярка/</span> — RegEx без учёта регистра, например <span class="cmd">/^(куплю|продам)/</span><br>
		<span class="cmd">from:Ник</span> — сообщения игрока (можно несколько раз)<br>
		<span class="cmd">world:"Ресурсы #2"</span> · <span class="cmd">in:global</span> / <span class="cmd">in:local</span> / <span class="cmd">in:system</span><br>
		<span class="cmd">after:2026-12-01</span> · <span class="cmd">before:2026-12-02</span></p>
		<p class="gray">Нажми на голову игрока в чате, чтобы найти все его сообщения.</p>`;
	// Minecraft-style option buttons: click for next value, shift+click for previous
	const cycle = (id, opts) => {
		const b = $(id);
		const show = () => (b.textContent = (opts.find(([v]) => v === b.dataset.v) || opts[0])[1]);
		show();
		b.onclick = (e) => {
			const i = opts.findIndex(([v]) => v === b.dataset.v);
			b.dataset.v = opts[(i + (e.shiftKey ? opts.length - 1 : 1)) % opts.length][0];
			show();
		};
	};
	cycle('sb-world', worldOpts);
	cycle('sb-ch', chOpts);
	$('sb-go').onclick = () => {
		const v = (id) => ($(id).dataset.v ?? $(id).value).trim();
		const parts = [];
		if (v('sb-text')) parts.push(v('sb-text'));
		for (const w of v('sb-not').split(/\s+/).filter(Boolean)) parts.push('-' + w);
		if (v('sb-re')) parts.push('/' + v('sb-re') + '/');
		for (const n of v('sb-from').split(/[\s,]+/).filter(Boolean)) parts.push('from:' + n);
		if (v('sb-world')) parts.push('world:' + quote(v('sb-world')));
		if (v('sb-ch')) parts.push('in:' + v('sb-ch'));
		if (v('sb-after')) parts.push('after:' + v('sb-after'));
		if (v('sb-before')) parts.push('before:' + v('sb-before'));
		history.pushState('', '', location.pathname);
		openFromHash();
		setSearch(parts.join(' '));
	};
}
$('btn-search-help').onclick = () => (location.hash = '#search');
lines.addEventListener('click', (e) => {
	const h = e.target.closest('.head');
	if (!h || !h.dataset.name) return;
	setSearch('from:' + h.dataset.name);
});
window.pepechatSearch = setSearch;

// ---------- tooltips ----------
// Server hovers include hints that do nothing on the site (Shift+click to DM).
const USELESS_TIP = /Shift\s*\+\s*ЛКМ/;
function plainOf(n) {
	if (n == null) return '';
	if (typeof n !== 'object') return String(n);
	if (Array.isArray(n)) return n.map(plainOf).join('');
	return (n.text ?? '') + (n.translate ?? '') + (n.extra || []).map(plainOf).join('');
}
function cleanTip(node) {
	if (Array.isArray(node)) {
		const out = [];
		for (const x of node) {
			if (typeof x === 'object' && x && USELESS_TIP.test(plainOf(x))) {
				// drop the hint together with the line break before it
				if (out.length && plainOf(out[out.length - 1]) === '\n') out.pop();
				continue;
			}
			out.push(cleanTip(x));
		}
		return out;
	}
	if (node && typeof node === 'object') {
		const c = { ...node };
		if (Array.isArray(c.extra)) c.extra = cleanTip(c.extra);
		return c;
	}
	return node;
}

let tipTarget = null;
document.addEventListener('mouseover', (e) => {
	const tt = e.target.closest('[data-tt]');
	if (tt) {
		if (tt === tipTarget) return;
		tipTarget = tt;
		tooltip.textContent = '';
		const inner = document.createElement('div');
		inner.className = 'ti';
		const sp = document.createElement('span');
		sp.textContent = tt.dataset.tt;
		inner.append(sp);
		tooltip.append(inner);
		tooltip.hidden = false;
		return;
	}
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
	renderInto(inner, typeof tip === 'object' ? cleanTip(tip) : tip);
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

// ---------- access gate ----------
// The chat is only for players the site knows were on the server; the server checks this too.
function renderGate() {
	const a = account.access;
	if (!a || a.ok) return;
	document.body.classList.add('gated');
	$('loader').hidden = true;
	let text;
	if (a.reason === 'closed') text = '<p>Сайт на рассмотрении у администрации, подождите пожалуйста</p>';
	else if (a.reason === 'login') text = '<p>Чат видят только игроки PepeLand.</p><p>Войди через свой Minecraft-аккаунт, чтобы его открыть.</p><p class="center"><a class="mc-btn" href="#account">Войти</a></p>';
	else text = `<p>Ты вошёл как <span class="green">${esc(account.name || '')}</span>, но сайт ещё не видел тебя на сервере.</p>
		<p>Поиграй на PepeLand с модом PepeChat или напиши что-нибудь в чат, когда рядом есть игрок с модом, и обнови страницу через пару минут.</p>`;
	$('lines').innerHTML = `<div class="empty gate">${text}</div>`;
}

// ---------- boot ----------
(async () => {
	const [lang, , status] = await Promise.all([
		fetch('/assets/lang.json').then((r) => r.json()).catch(() => ({})),
		applyEmoji(),
		fetch('/api/status').then((r) => r.json()).catch(() => null),
	]);
	setLang(lang);
	await loadMe();
	if (account.access && !account.access.ok) {
		renderGate();
		openFromHash();
		return;
	}
	state.status = status;
	renderStatus();
	renderTabs();
	openFromHash();
	await reload();
	connect();
})();
