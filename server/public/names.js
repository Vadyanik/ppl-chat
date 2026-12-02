// Short world names (МП1, МР2, ...) shown by default; full names can be turned on in settings.
const SHORT = {
	'Постройки #1': 'МП1',
	'Постройки #2': 'МП2',
	'Ресурсы #1': 'МР1',
	'Ресурсы #2': 'МР2',
	'Фермы': 'МФ',
	'Торговля': 'ТЗ',
	'Лобби': 'Лобби',
};
let short = true;

export function setShortNames(on) {
	short = on;
}

/** Display name of a world (the real name stays the key everywhere). */
export function wname(w) {
	if (!short || !w) return w;
	if (SHORT[w]) return SHORT[w];
	// unknown "Постройки #3" style names: first letters of the kind + number
	const m = /^(Постройки|Ресурсы|Фермы) #(\d+)$/.exec(w);
	return m ? { Постройки: 'МП', Ресурсы: 'МР', Фермы: 'МФ' }[m[1]] + m[2] : w;
}

/** Rewrites the "[Мир: Name]" prefix of a global message. */
export function shortPrefix(s) {
	return short && s ? s.replace(/\[Мир: ([^\]"]{1,40})\]/g, (all, w) => '[' + wname(w) + ']') : s;
}
