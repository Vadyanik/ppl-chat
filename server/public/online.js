// "Онлайн" part of the statistics screen: how many players each world had, hour by hour.
import { wname } from './names.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const n1 = (x) => (Math.round(x * 10) / 10).toLocaleString('ru-RU');
const DAY = 86400_000, HOUR = 3600_000;
const WD = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const PERIODS = [
	{ label: 'Сутки', days: 1, group: 1 },
	{ label: 'Неделя', days: 7, group: 1 },
	{ label: 'Месяц', days: 30, group: 4 },
];
const state = { world: null, period: 1 };
const time = new Intl.DateTimeFormat('ru-RU', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' });
const hhmm = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;

export async function renderOnline(box) {
	let data;
	try {
		const r = await fetch('/api/online');
		if (!r.ok) throw new Error(r.status);
		data = await r.json();
	} catch {
		box.innerHTML = '<p class="center gray">Не удалось загрузить онлайн</p>';
		return;
	}
	if (!data.worlds.length) {
		box.innerHTML = '<p class="center gray">Пока пусто</p>';
		return;
	}
	// the best recorded world first
	if (!data.worlds.some((w) => w.name === state.world)) state.world = [...data.worlds].sort((a, b) => b.hours - a.hours)[0].name;
	box.innerHTML = `
		<div class="top-controls"><button class="mc-btn" data-b="world"></button><button class="mc-btn" data-b="period"></button></div>
		<p class="online-now" data-r="chart"></p>
		<div class="chart online-chart"></div>
		<div class="online-axis gray"></div>
		<div class="legend"><span><i style="background:#55FF55"></i>средний онлайн</span><span><i class="st-unknown"></i>никого с модом не было, онлайн неизвестен</span></div>
		<h3>Когда больше всего народу</h3>
		<p class="online-now" data-r="heat"></p>
		<div class="heat"></div>
		<h3>Рекорды онлайна</h3>
		<div class="online-table"></div>`;
	const $ = (s) => box.querySelector(s);

	const draw = () => {
		const w = data.worlds.find((x) => x.name === state.world);
		const p = PERIODS[state.period];
		$('[data-b=world]').textContent = 'Мир: ' + wname(w.name);
		$('[data-b=period]').textContent = 'Период: ' + p.label;

		// ---------- over time ----------
		const cols = [];
		const len = w.hourly.length;
		for (let end = len; end > 0 && cols.length < (p.days * 24) / p.group; end -= p.group) {
			const from = Math.max(0, end - p.group);
			const v = w.hourly.slice(from, end).filter((x) => x !== null);
			const m = w.hourlyMax.slice(from, end).filter((x) => x !== null);
			cols.unshift({ from: data.start + from * HOUR, to: data.start + end * HOUR, avg: v.length ? mean(v) : null, max: m.length ? Math.max(...m) : null });
		}
		const top = Math.max(1, ...cols.map((c) => c.avg ?? 0));
		const known = cols.filter((c) => c.avg !== null);
		const best = known.reduce((a, c) => (!a || c.max > a.max ? c : a), null);
		const idle = known.length
			? `В среднем ${n1(mean(known.map((c) => c.avg)))}, больше всего ${best.max} (${time.format(best.from)})`
			: 'За это время онлайн никто не записывал';
		const chart = $('.online-chart');
		chart.innerHTML = cols.map((c, i) => `<div class="col${c.avg === null ? ' st-unknown' : ''}" data-i="${i}">${c.avg === null ? '' : `<b style="height:${(c.avg / top) * 100}%;background:#55FF55"></b>`}</div>`).join('');
		readout($('[data-r=chart]'), chart, idle, (i) => {
			const c = cols[i];
			const when = `${time.format(c.from)}–${hhmm.format(Math.min(c.to, Date.now()))}`;
			return c.avg === null ? `${when}: неизвестно` : `${when}: в среднем ${n1(c.avg)}, максимум ${c.max}`;
		});
		const first = cols[0].from, last = cols[cols.length - 1].to;
		const fmt = p.days === 1 ? hhmm : dayFmt;
		$('.online-axis').innerHTML = [0, 0.25, 0.5, 0.75, 1].map((x) => `<span>${fmt.format(first + (last - first) * x)}</span>`).join('');

		// ---------- weekday x hour, viewer's time zone, everything we have ----------
		const cells = Array.from({ length: 7 * 24 }, () => []);
		w.hourly.forEach((v, i) => {
			if (v === null) return;
			const d = new Date(data.start + i * HOUR);
			cells[((d.getDay() + 6) % 7) * 24 + d.getHours()].push(v);
		});
		const avgs = cells.map((c) => (c.length ? mean(c) : null));
		const hot = Math.max(1, ...avgs.map((x) => x ?? 0));
		const bi = avgs.indexOf(Math.max(...avgs.map((x) => x ?? -1)));
		const cellName = (i) => `${WD[Math.floor(i / 24)]}, ${i % 24}:00–${(i % 24) + 1}:00`;
		const heat = $('.heat');
		heat.innerHTML = WD.map((d, r) => `<span class="gray">${d}</span>` + avgs.slice(r * 24, r * 24 + 24)
			.map((v, h) => `<b data-i="${r * 24 + h}"${v === null ? ' class="st-unknown"' : ` style="background:rgba(85,255,85,${(0.06 + 0.94 * (v / hot)).toFixed(3)})"`}></b>`).join('')).join('') +
			'<span></span>' + Array.from({ length: 24 }, (_, h) => `<em class="gray">${h % 6 ? '' : h}</em>`).join('');
		readout($('[data-r=heat]'), heat, avgs[bi] === null ? 'Пока мало данных' : `Самое людное время: ${cellName(bi)}, в среднем ${n1(avgs[bi])}`, (i) => (avgs[i] === null ? `${cellName(i)}: неизвестно` : `${cellName(i)}: в среднем ${n1(avgs[i])}`));
	};

	const cycle = (key, n, get, set) => {
		$(`[data-b=${key}]`).onclick = (e) => {
			set((get() + (e.shiftKey ? n - 1 : 1)) % n);
			draw();
		};
	};
	cycle('world', data.worlds.length, () => data.worlds.findIndex((w) => w.name === state.world), (i) => (state.world = data.worlds[i].name));
	cycle('period', PERIODS.length, () => state.period, (i) => (state.period = i));
	draw();

	$('.online-table').innerHTML = '<span class="yellow">Мир</span><span class="yellow v">Рекорд</span><span class="yellow v">Когда</span><span class="yellow v">Средний</span>' +
		[...data.worlds].sort((a, b) => b.peak.n - a.peak.n)
			.map((w) => `<span>${esc(wname(w.name))}</span><span class="v green">${w.peak.n}</span><span class="v gray">${w.peak.ts ? dayFmt.format(w.peak.ts) + ' ' + hhmm.format(w.peak.ts) : '—'}</span><span class="v">${n1(w.avg)}</span>`).join('');
}

/** One line of text above a chart: a summary, or the column under the pointer (tap works too). */
function readout(line, chart, idle, text) {
	line.textContent = idle;
	chart.onpointermove = chart.onpointerdown = (e) => {
		const el = e.target.closest('[data-i]');
		line.textContent = el ? text(+el.dataset.i) : idle;
	};
	chart.onpointerleave = (e) => {
		if (e.pointerType === 'mouse') line.textContent = idle;
	};
}
