// Keeps the chat emoji of the PepeLand resource pack in sync with Modrinth.
// Only bitmap font providers matter; models and other textures are ignored.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const UA = 'pepechat-site (github.com/Vadyanik/ppl-chat)';

export class EmojiStore {
	/** @param project Modrinth slug, @param id short name used in file names */
	constructor(dir, log, project, id) {
		this.dir = path.join(dir, 'emoji');
		this.log = (m) => log(`emoji[${id}]: ${m}`);
		this.project = project;
		fs.mkdirSync(this.dir, { recursive: true });
		this.mapFile = path.join(this.dir, id === 'pepeland' ? 'map.json' : `map-${id}.json`);
		this.data = { version: null, glyphs: {} };
		try {
			this.data = JSON.parse(fs.readFileSync(this.mapFile, 'utf8'));
		} catch {}
	}

	json() {
		return this.data;
	}

	file(name) {
		if (!/^[0-9a-f]{40}\.png$/.test(name)) return null;
		const p = path.join(this.dir, name);
		return fs.existsSync(p) ? p : null;
	}

	async refresh() {
		const res = await fetch(`https://api.modrinth.com/v2/project/${this.project}/version`, { headers: { 'User-Agent': UA } });
		if (!res.ok) throw new Error('modrinth ' + res.status);
		const versions = await res.json();
		const v = versions.find((x) => x.files?.length);
		if (!v) return;
		const file = v.files.find((f) => f.primary) || v.files[0];
		const id = v.id + ':' + (file.hashes?.sha1 || file.url);
		const hasNames = Object.values(this.data.glyphs || {})[0]?.name !== undefined;
		if (this.data.source === id && hasNames) return;
		this.log(`downloading ${v.version_number}`);
		const zipRes = await fetch(file.url, { headers: { 'User-Agent': UA } });
		if (!zipRes.ok) throw new Error('download ' + zipRes.status);
		const buf = Buffer.from(await zipRes.arrayBuffer());
		const glyphs = this.extract(buf);
		this.data = { version: v.version_number, source: id, updated: Date.now(), glyphs };
		fs.writeFileSync(this.mapFile + '.tmp', JSON.stringify(this.data));
		fs.renameSync(this.mapFile + '.tmp', this.mapFile);
		this.log(`${Object.keys(glyphs).length} glyphs from ${v.version_number}`);
	}

	extract(buf) {
		const entries = readZip(buf);
		const byName = new Map(entries.map((e) => [e.name, e]));
		const glyphs = {};
		const fontFiles = entries.filter((e) => /^assets\/[^/]+\/font\/[^/]+\.json$/.test(e.name));
		for (const fe of fontFiles) {
			const fontNs = fe.name.split('/')[1];
			const fontId = fontNs + ':' + fe.name.split('/').pop().replace(/\.json$/, '');
			if (fontId !== 'minecraft:default') continue; // chat uses the default font
			let def;
			try {
				def = JSON.parse(unzipEntry(buf, fe).toString('utf8').replace(/^﻿/, ''));
			} catch {
				continue;
			}
			for (const p of def.providers || []) {
				if (p.type !== 'bitmap' || !p.file || !Array.isArray(p.chars)) continue;
				const [ns, rel] = p.file.includes(':') ? p.file.split(':', 2) : ['minecraft', p.file];
				const entry = byName.get(`assets/${ns}/textures/${rel}`);
				if (!entry) continue;
				const png = unzipEntry(buf, entry);
				const size = pngSize(png);
				if (!size) continue;
				const sha = crypto.createHash('sha1').update(png).digest('hex');
				fs.writeFileSync(path.join(this.dir, sha + '.png'), png);
				const rows = p.chars.map((r) => Array.from(r));
				const cols = Math.max(...rows.map((r) => r.length));
				rows.forEach((row, ry) =>
					row.forEach((c, rx) => {
						if (c === '\u0000' || c === ' ' || glyphs[c]) return; // first provider wins, like in the game
						glyphs[c] = {
							name: rel.split('/').pop().replace(/\.png$/, ''),
							img: sha,
							w: size.w,
							h: size.h,
							cols,
							rows: rows.length,
							x: rx,
							y: ry,
							height: p.height ?? 8,
							ascent: p.ascent ?? 7,
						};
					}),
				);
			}
		}
		return glyphs;
	}
}

function pngSize(b) {
	if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47) return null;
	return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}

function readZip(buf) {
	let eocd = -1;
	for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
		if (buf.readUInt32LE(i) === 0x06054b50) {
			eocd = i;
			break;
		}
	}
	if (eocd < 0) throw new Error('not a zip');
	const count = buf.readUInt16LE(eocd + 10);
	let off = buf.readUInt32LE(eocd + 16);
	const out = [];
	for (let i = 0; i < count; i++) {
		if (buf.readUInt32LE(off) !== 0x02014b50) break;
		const method = buf.readUInt16LE(off + 10);
		const csize = buf.readUInt32LE(off + 20);
		const nameLen = buf.readUInt16LE(off + 28);
		const extraLen = buf.readUInt16LE(off + 30);
		const commentLen = buf.readUInt16LE(off + 32);
		const local = buf.readUInt32LE(off + 42);
		const name = buf.subarray(off + 46, off + 46 + nameLen).toString('utf8');
		out.push({ name, method, csize, local });
		off += 46 + nameLen + extraLen + commentLen;
	}
	return out;
}

function unzipEntry(buf, e) {
	const l = e.local;
	const start = l + 30 + buf.readUInt16LE(l + 26) + buf.readUInt16LE(l + 28);
	const data = buf.subarray(start, start + e.csize);
	if (e.method === 0) return Buffer.from(data);
	if (e.method === 8) return zlib.inflateRawSync(data);
	throw new Error('zip method ' + e.method);
}
