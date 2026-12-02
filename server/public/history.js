import { head } from './render.js';
import { wname } from './names.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const WORLD_COLORS = ['#55FF55', '#55FFFF', '#FFAA00', '#FF55FF', '#5555FF', '#FFFF55', '#FF5555', '#00AAAA', '#AA00AA', '#00AA00', '#AAAAAA', '#0000AA'];
export function worldColor(worlds, name) {
	const i = worlds.findIndex((w) => w.name === name);
	return WORLD_COLORS[(i < 0 ? worlds.length : i) % WORLD_COLORS.length];
}

export function fmtDur(ms) {
	const m = Math.round(ms / 60000);
	if (m < 60) return m + ' мин';
	return Math.floor(m / 60) + ' ч ' + (m % 60) + ' мин';
}

export function renderHistory(body, h) {
	const GRACE = 15000;
	const worlds = h.worlds;
	const known = (t) => worlds.filter((w) => w.first_seen <= t).map((w) => w.name);
	const covered = (t) => new Set(h.coverage.filter((c) => c.start <= t && t <= c.end + GRACE).map((c) => c.world));
	const stateAt = (t) => {
		const p = h.presence.find((x) => x.start <= t && t <= x.end + GRACE);
		if (p) return p.world;
		const cov = covered(t);
		const k = known(t);
		return k.length && k.every((w) => cov.has(w)) ? '#off' : '#unk';
	};

	const totals = new Map();
	let total = 0;
	for (const p of h.presence) {
		const d = Math.max(p.end - p.start, 0);
		totals.set(p.world, (totals.get(p.world) || 0) + d);
		total += d;
	}

	const wrap = document.createElement('div');
	wrap.className = 'hist';
	wrap.innerHTML = `<div class="me">${'<i class="hd"></i>'}<span>${esc(h.name)}</span></div>
		<h3>За последние 7 дней (сколько удалось увидеть)</h3>`;
	wrap.querySelector('.hd').replaceWith(head(null, h.name));
	const tot = document.createElement('div');
	tot.className = 'totals';
	tot.innerHTML = `<span>Всего</span><span class="v green">${fmtDur(total)}</span>` +
		[...totals].sort((a, b) => b[1] - a[1]).map(([w, d]) => `<span><i class="sw" style="background:${worldColor(worlds, w)}"></i>${esc(wname(w))}</span><span class="v">${fmtDur(d)}</span>`).join('');
	wrap.append(tot);

	const legend = document.createElement('div');
	legend.className = 'legend';
	legend.innerHTML = worlds.map((w) => `<span><i style="background:${worldColor(worlds, w.name)}"></i>${esc(wname(w.name))}</span>`).join('') +
		'<span><i class="st-offline"></i>не в сети</span><span><i class="st-unknown"></i>неизвестно (миры не отслеживались)</span>';
	const h3 = document.createElement('h3');
	h3.textContent = 'По дням';
	wrap.append(h3, legend);

	const SLOT = 5 * 60000;
	const dayStart = new Date(h.to);
	dayStart.setHours(0, 0, 0, 0);
	for (let d = 0; d < 7; d++) {
		const start = dayStart.getTime() - d * 86400000;
		const row = document.createElement('div');
		row.className = 'day-row';
		const lbl = document.createElement('span');
		lbl.className = 'lbl';
		lbl.textContent = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', weekday: 'short' }).format(start);
		const bar = document.createElement('div');
		bar.className = 'bar';
		let runState = null, runLen = 0, runFrom = start;
		const flush = (until) => {
			if (!runLen) return;
			const b = document.createElement('b');
			b.style.flex = String(runLen);
			if (runState === '#off') b.className = 'st-offline';
			else if (runState === '#unk' || runState === '#future') b.className = runState === '#future' ? '' : 'st-unknown';
			else b.style.background = worldColor(worlds, runState);
			const label = runState === '#off' ? 'не в сети' : runState === '#unk' ? 'неизвестно' : runState === '#future' ? '' : wname(runState);
			if (label) b.title = `${label}: ${timeShort(runFrom)}–${timeShort(until)}`;
			bar.append(b);
		};
		for (let t = start; t < start + 86400000; t += SLOT) {
			const st = t > Date.now() ? '#future' : stateAt(t + SLOT / 2);
			if (st !== runState) {
				flush(t);
				runState = st;
				runLen = 0;
				runFrom = t;
			}
			runLen++;
		}
		flush(start + 86400000);
		row.append(lbl, bar);
		wrap.append(row);
	}
	const hours = document.createElement('div');
	hours.className = 'hours';
	hours.innerHTML = '<span>0:00</span><span>6:00</span><span>12:00</span><span>18:00</span><span>24:00</span>';
	wrap.append(hours);
	const note = document.createElement('p');
	note.className = 'gray center';
	note.style.marginTop = 'calc(8 * var(--px))';
	note.textContent = 'Время считается только тогда, когда в твоём мире был хоть один игрок с модом. Полосатым отмечено время, про которое мы честно ничего не знаем.';
	wrap.append(note);
	body.textContent = '';
	body.append(wrap);
}

const timeShort = (t) => new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(t);

