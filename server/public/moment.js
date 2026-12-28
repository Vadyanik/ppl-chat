// Admin page: who was on the server at a chosen moment, with a replay.
import { head } from './render.js';
import { wname } from './names.js';

const clock = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const MIN = 60_000;
const el = (tag, cls, text) => {
	const e = document.createElement(tag);
	if (cls) e.className = cls;
	if (text !== undefined) e.textContent = text;
	return e;
};
const localInput = (t) => new Date(t - new Date(t).getTimezoneOffset() * MIN).toISOString().slice(0, 19);

export function mountMoment(box, auth) {
	let at = Date.now(), timer = null, seq = 0;
	const row = el('div', 'row');
	const input = el('input', 'mc-input');
	input.type = 'datetime-local';
	input.step = 1;
	const button = (text, fn) => {
		const b = el('button', 'mc-btn', text);
		b.onclick = fn;
		return b;
	};
	const play = button('▶ Повтор', () => (timer ? stop() : start()));
	const step = (text, ms) => button(text, () => go(at + ms));
	row.append(input, step('-1 ч', -60 * MIN), step('-10 мин', -10 * MIN), step('-1 мин', -MIN), step('+1 мин', MIN), step('+10 мин', 10 * MIN), step('+1 ч', 60 * MIN), button('Сейчас', () => go(Date.now())), play);
	const worlds = el('div', 'moment-worlds');
	const log = el('div', 'moment-log');
	box.append(row, worlds, el('p', 'gray', 'Кто заходил и выходил за 10 минут до и после:'), log);

	function stop() {
		clearInterval(timer);
		timer = null;
		play.textContent = '▶ Повтор';
	}
	function start() {
		// one minute of the past per second
		play.textContent = '■ Стоп';
		timer = setInterval(() => (at + MIN >= Date.now() ? stop() : go(at + MIN)), 1000);
	}
	async function go(t) {
		at = Math.min(t, Date.now());
		input.value = localInput(at);
		const mine = ++seq;
		const r = await fetch('/api/admin/online?at=' + at, { headers: auth() }).catch(() => null);
		if (!r?.ok || mine !== seq) return;
		draw(await r.json());
	}
	function draw(d) {
		worlds.textContent = '';
		for (const w of d.worlds) {
			const c = el('div', 'moment-world');
			c.append(el('div', w.watched ? 'on' : 'gray', `${wname(w.name)}: ${w.watched ? w.players.length : 'неизвестно'}`));
			for (const p of w.watched ? w.players : []) {
				const line = el('div', 'moment-player');
				line.title = 'В этом мире с ' + clock.format(p.since);
				line.append(head(null, p.name), p.name);
				c.append(line);
			}
			worlds.append(c);
		}
		log.textContent = '';
		let marked = false;
		const mark = () => {
			marked = true;
			const m = el('div', 'moment-mark', `── ${clock.format(d.at)} ──`);
			log.append(m);
			return m;
		};
		let m = null;
		for (const e of d.events) {
			if (!marked && e.ts > d.at) m = mark();
			log.append(el('div', e.join ? 'on' : 'err', `${clock.format(e.ts)} [${e.join ? '+' : '-'}] ${e.name}, ${wname(e.world)}`));
		}
		if (!marked) m = mark();
		log.scrollTop = m.offsetTop - log.offsetTop - log.clientHeight / 2;
	}
	input.onchange = () => {
		const t = new Date(input.value).getTime();
		if (t) go(t);
	};
	go(at);
}
