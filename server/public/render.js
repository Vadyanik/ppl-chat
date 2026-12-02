// Renders Minecraft text components (as JSON) into DOM nodes.

const NAMED = {
	black: '#000000', dark_blue: '#0000AA', dark_green: '#00AA00', dark_aqua: '#00AAAA',
	dark_red: '#AA0000', dark_purple: '#AA00AA', gold: '#FFAA00', gray: '#AAAAAA',
	dark_gray: '#555555', blue: '#5555FF', green: '#55FF55', aqua: '#55FFFF',
	red: '#FF5555', light_purple: '#FF55FF', yellow: '#FFFF55', white: '#FFFFFF',
};
const LEGACY = '0123456789abcdef';
const LEGACY_NAMES = Object.keys(NAMED);

let LANG = {};
let EMOJI = {};
export function setLang(l) { LANG = l || {}; }
/** Later packs override earlier ones, so pass the PepeLand pack last. */
export function setEmoji(...packs) {
	EMOJI = Object.assign({}, ...packs.map((p) => (p && p.glyphs) || {}));
}

export function colorOf(c) {
	if (!c) return null;
	if (c.startsWith('#')) return c;
	return NAMED[c] || null;
}

function shadow(hex) {
	const n = parseInt(hex.slice(1), 16);
	const r = ((n >> 16) & 255) >> 2, g = ((n >> 8) & 255) >> 2, b = (n & 255) >> 2;
	return `rgb(${r},${g},${b})`;
}

function applyStyle(el, st) {
	const col = st.color || '#FFFFFF';
	el.style.color = col;
	el.style.setProperty('--sh', shadow(col));
	if (st.bold) el.classList.add('b');
	if (st.italic) el.classList.add('i');
	if (st.underlined) el.classList.add('u');
	if (st.strikethrough) el.classList.add('s');
	if (st.underlined && st.strikethrough) el.classList.add('us');
	if (st.obfuscated) el.classList.add('obf');
}

function inherit(parent, node) {
	const st = { ...parent };
	for (const k of ['bold', 'italic', 'underlined', 'strikethrough', 'obfuscated']) if (node[k] !== undefined) st[k] = !!node[k];
	if (node.color) st.color = colorOf(node.color) || st.color;
	if (node.font) st.font = node.font;
	const hover = node.hover_event || node.hoverEvent;
	if (hover && hover.action === 'show_text') st.hover = hover.value ?? hover.contents;
	const click = node.click_event || node.clickEvent;
	if (click && click.action === 'open_url' && /^https?:\/\//i.test(click.url || click.value || '')) st.link = click.url || click.value;
	return st;
}

/** Appends text, honouring legacy § codes and resource-pack emoji glyphs. */
function appendText(parent, text, st, ctx) {
	if (!text) return;
	let cur = { ...st };
	let buf = '';
	const flush = () => {
		if (!buf) return;
		appendRun(parent, buf, cur, ctx);
		buf = '';
	};
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (ch === '§' && i + 1 < text.length) {
			flush();
			const code = text[++i].toLowerCase();
			const ci = LEGACY.indexOf(code);
			if (ci >= 0) cur = { ...st, color: NAMED[LEGACY_NAMES[ci]], bold: false, italic: false, underlined: false, strikethrough: false, obfuscated: false };
			else if (code === 'l') cur.bold = true;
			else if (code === 'o') cur.italic = true;
			else if (code === 'n') cur.underlined = true;
			else if (code === 'm') cur.strikethrough = true;
			else if (code === 'k') cur.obfuscated = true;
			else if (code === 'r') cur = { ...st };
			continue;
		}
		buf += ch;
	}
	flush();
}

function appendRun(parent, text, st, ctx) {
	const span = document.createElement('span');
	applyStyle(span, st);
	let plain = '';
	for (const ch of text) {
		const g = ch === '￼' ? null : EMOJI[ch];
		if (g) {
			if (plain) { span.append(plain); plain = ''; }
			span.append(emojiEl(g));
		} else if (ch !== '￼') {
			plain += ch;
		}
	}
	if (plain) span.append(plain);
	// Chat-heads style: put the head right before the nickname. Gradient nicks
	// arrive one letter per component, so match the name across runs.
	if (ctx.headFor && ctx.sender && !ctx.headDone && text.trim()) {
		const t = ctx.acc ? text : text.trimStart();
		if (ctx.sender.startsWith(ctx.acc + t)) {
			if (!ctx.acc) {
				ctx.mark = document.createComment('h');
				parent.append(ctx.mark);
			}
			ctx.acc += t;
			if (ctx.acc === ctx.sender) {
				ctx.headDone = true;
				ctx.mark.replaceWith(head(ctx.skin, ctx.sender));
			}
		} else {
			if (ctx.mark) ctx.mark.remove();
			ctx.mark = null;
			ctx.acc = '';
		}
	}
	if (st.hover) span.dataset.tip = ctx.tips.push(st.hover) - 1;
	if (st.link) {
		const a = document.createElement('a');
		a.href = st.link;
		a.target = '_blank';
		a.rel = 'noopener nofollow';
		a.append(span);
		parent.append(a);
	} else {
		parent.append(span);
	}
}

function emojiEl(g) {
	const e = document.createElement('i');
	e.className = 'emoji';
	const cw = g.w / g.cols, ch = g.h / g.rows;
	const scale = g.height / ch; // texture px -> font px
	e.style.setProperty('--w', (cw * scale).toFixed(3));
	e.style.setProperty('--h', g.height);
	e.style.setProperty('--bw', (g.w * scale).toFixed(3));
	e.style.setProperty('--bh', (g.h * scale).toFixed(3));
	e.style.setProperty('--bx', (-g.x * cw * scale).toFixed(3));
	e.style.setProperty('--by', (-g.y * ch * scale).toFixed(3));
	e.style.setProperty('--drop', g.height - g.ascent);
	e.style.backgroundImage = `url(/emoji/${g.img}.png)`;
	return e;
}

export function head(skin, name) {
	const h = document.createElement('i');
	h.className = 'head';
	const url = skin || `https://mc-heads.net/skin/${encodeURIComponent(name || 'steve')}`;
	h.style.setProperty('--skin', `url("${url}")`);
	if (name) {
		h.dataset.name = name;
		h.title = name;
	}
	return h;
}

function translate(node, st, parent, ctx) {
	const fmt = LANG[node.translate] ?? node.fallback ?? node.translate;
	const args = node.with || [];
	let idx = 0;
	const re = /%(?:(\d+)\$)?([sd%])/g;
	let last = 0, m;
	while ((m = re.exec(fmt))) {
		appendText(parent, fmt.slice(last, m.index), st, ctx);
		last = re.lastIndex;
		if (m[2] === '%') { appendText(parent, '%', st, ctx); continue; }
		const i = m[1] ? +m[1] - 1 : idx++;
		if (args[i] !== undefined) renderNode(args[i], st, parent, ctx);
	}
	appendText(parent, fmt.slice(last), st, ctx);
}

function renderNode(node, parentStyle, parent, ctx) {
	if (node == null) return;
	if (typeof node === 'string' || typeof node === 'number' || typeof node === 'boolean') {
		appendText(parent, String(node), parentStyle, ctx);
		return;
	}
	if (Array.isArray(node)) {
		if (!node.length) return;
		const first = node[0];
		const st = typeof first === 'object' && first && !Array.isArray(first) ? inherit(parentStyle, first) : parentStyle;
		renderNode(first, parentStyle, parent, ctx);
		for (let i = 1; i < node.length; i++) renderNode(node[i], st, parent, ctx);
		return;
	}
	const st = inherit(parentStyle, node);
	if (node.player && typeof node.player === 'object') {
		parent.append(head(node.player.skin, node.player.name));
	} else if (node.translate) {
		translate(node, st, parent, ctx);
	} else if (node.text !== undefined) {
		appendText(parent, String(node.text), st, ctx);
	} else if (node.keybind) {
		appendText(parent, node.keybind, st, ctx);
	} else if (node.selector) {
		appendText(parent, node.selector, st, ctx);
	} else if (node.score) {
		appendText(parent, node.score.value ?? '', st, ctx);
	}
	if (Array.isArray(node.extra)) for (const e of node.extra) renderNode(e, st, parent, ctx);
}

/**
 * @param json component JSON string (or null)
 * @param text plain fallback
 * @param opts { sender, skin, headFor }
 * @returns { el, tips }
 */
export function renderComponent(json, text, opts = {}) {
	const el = document.createElement('span');
	const ctx = { tips: [], sender: opts.sender, skin: opts.skin, headFor: !!opts.headFor, headDone: false, acc: '', mark: null };
	let node = null;
	if (json) {
		try { node = JSON.parse(json); } catch { node = null; }
	}
	renderNode(node ?? text ?? '', { color: '#FFFFFF' }, el, ctx);
	return { el, tips: ctx.tips };
}

export function renderInto(parent, nodeOrJson, opts = {}) {
	let json = null, text = '';
	if (typeof nodeOrJson === 'string') {
		try { JSON.parse(nodeOrJson); json = nodeOrJson; } catch { text = nodeOrJson; }
	} else {
		json = JSON.stringify(nodeOrJson);
	}
	const { el, tips } = renderComponent(json, text, opts);
	parent.append(el);
	return tips;
}

// §k / obfuscated: swap glyphs for random ones of similar width.
const OBF = 'ABCDEFGHJKLMNOPQRSTUVWXYZabcdeghjmnopqrsuvwxyz0123456789#$%&?';
setInterval(() => {
	for (const el of document.querySelectorAll('.obf')) {
		if (!el.dataset.len) el.dataset.len = el.textContent.length;
		let s = '';
		for (let i = 0; i < +el.dataset.len; i++) s += OBF[(Math.random() * OBF.length) | 0];
		el.textContent = s;
	}
}, 80);
