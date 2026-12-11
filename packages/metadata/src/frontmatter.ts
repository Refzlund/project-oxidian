import { resolveTarget, validTag, type FmState } from './state';

/** A line that closes the frontmatter. */
export const FM_CLOSE = /^(?:---|\.\.\.)[ \t]*$/;

export const newFm = (): FmState => ({
	props: {},
	line: '',
	size: 0,
	key: null,
	mode: 'none',
	style: '',
	indent: -1,
	lines: [],
});

const BAD: unique symbol = Symbol('bad');
type Bad = typeof BAD;

const WIKI_VALUE = /^\[\[[^[\]]*\]\]$/;
const NUMBER = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;
const REST_OK = /^[ \t]*(?:#.*)?$/;

function plain(p: string): unknown {
	if (p === 'true' || p === 'True' || p === 'TRUE') return true;
	if (p === 'false' || p === 'False' || p === 'FALSE') return false;
	if (p === 'null' || p === 'Null' || p === 'NULL' || p === '~') return null;
	if (NUMBER.test(p)) {
		const n = Number(p);
		if (Number.isFinite(n)) return n;
	}
	return p;
}

function parseQuoted(s: string, i: number): { value: string; end: number } | null {
	const q = s[i];
	let out = '';
	for (let j = i + 1; j < s.length; j++) {
		const c = s[j]!;
		if (q === "'") {
			if (c === "'") {
				if (s[j + 1] === "'") {
					out += "'";
					j++;
					continue;
				}
				return { value: out, end: j + 1 };
			}
			out += c;
			continue;
		}
		if (c === '"') return { value: out, end: j + 1 };
		if (c === '\\') {
			const e = s[++j];
			if (e === undefined) return null;
			if (e === 'n') out += '\n';
			else if (e === 't') out += '\t';
			else if (e === 'r') out += '\r';
			else if (e === '0') out += '\0';
			else if (e === 'u' || e === 'x') {
				const len = e === 'u' ? 4 : 2;
				const hex = s.slice(j + 1, j + 1 + len);
				if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== len) return null;
				out += String.fromCharCode(parseInt(hex, 16));
				j += len;
			} else out += e;
			continue;
		}
		out += c;
	}
	return null;
}

/** A flow sequence `[a, "b", [c]]` starting at `s[i] === '['`. */
function parseFlow(s: string, i: number, depth: number): { value: unknown[]; end: number } | null {
	if (depth > 32) return null;
	const out: unknown[] = [];
	let j = i + 1;
	const skip = () => {
		while (j < s.length && (s[j] === ' ' || s[j] === '\t')) j++;
	};
	skip();
	if (s[j] === ']') return { value: out, end: j + 1 };
	for (;;) {
		skip();
		const c = s[j];
		if (c === undefined) return null;
		if (c === ']') return { value: out, end: j + 1 };
		if (c === ',') return null;
		if (c === '[') {
			const w = /^\[\[[^[\]]*\]\]/.exec(s.slice(j));
			if (w) {
				out.push(w[0]);
				j += w[0].length;
			} else {
				const r = parseFlow(s, j, depth + 1);
				if (!r) return null;
				out.push(r.value);
				j = r.end;
			}
		} else if (c === '"' || c === "'") {
			const r = parseQuoted(s, j);
			if (!r) return null;
			out.push(r.value);
			j = r.end;
		} else {
			let k = j;
			while (k < s.length && s[k] !== ',' && s[k] !== ']' && s[k] !== '[') k++;
			const p = s.slice(j, k).trim();
			if (p === '' || p.startsWith('{') || /:\s|:$/.test(p)) return null;
			out.push(plain(p));
			j = k;
		}
		skip();
		if (s[j] === ',') {
			j++;
			continue;
		}
		if (s[j] === ']') return { value: out, end: j + 1 };
		return null;
	}
}

function parseValue(v: string): unknown | Bad {
	if (v.startsWith('#')) return null;
	if (v[0] === '"' || v[0] === "'") {
		const q = parseQuoted(v, 0);
		if (!q || !REST_OK.test(v.slice(q.end))) return BAD;
		return q.value;
	}
	const p = v.replace(/[ \t]+#.*$/, '');
	if (p[0] === '[') {
		if (WIKI_VALUE.test(p)) return p;
		const r = parseFlow(p, 0, 0);
		if (!r || !REST_OK.test(p.slice(r.end))) return BAD;
		return r.value;
	}
	if (/:[ \t]/.test(p) || p.endsWith(':')) return BAD;
	return plain(p);
}

function endBlock(fm: FmState): void {
	const key = fm.key;
	if (key !== null) {
		const lines = fm.lines;
		let end = lines.length;
		while (end > 0 && lines[end - 1] === '') end--;
		const content = lines.slice(0, end);
		let text = '';
		if (fm.style[0] === '|') text = content.join('\n');
		else
			for (const l of content) {
				if (l === '') text += '\n';
				else if (text === '' || text.endsWith('\n')) text += l;
				else text += ' ' + l;
			}
		if (content.length > 0) {
			if (fm.style.includes('+')) text += '\n'.repeat(lines.length - end + 1);
			else if (!fm.style.includes('-')) text += '\n';
		}
		fm.props[key] = text;
	}
	fm.key = null;
	fm.mode = 'none';
	fm.style = '';
	fm.indent = -1;
	fm.lines = [];
}

/** Read one whole frontmatter line (without its line break). False if it is malformed. */
export function fmLine(fm: FmState, line: string): boolean {
	if (fm.mode === 'block') {
		if (line.trim() === '') {
			fm.lines.push('');
			return true;
		}
		const ind = line.length - line.trimStart().length;
		if (fm.indent < 0 && ind > 0) fm.indent = ind;
		if (ind > 0 && ind >= fm.indent) {
			fm.lines.push(line.slice(fm.indent));
			return true;
		}
		endBlock(fm);
	}
	const t = line.trim();
	if (t === '' || t.startsWith('#')) return true;
	const item = /^[ \t]*-(?:[ \t]+(.*))?$/.exec(line);
	if (item) {
		if (fm.key === null) return false;
		const raw = (item[1] ?? '').trim();
		const v = raw === '' ? null : parseValue(raw);
		if (v === BAD) return false;
		if (fm.mode === 'none') {
			fm.props[fm.key] = [];
			fm.mode = 'list';
		}
		(fm.props[fm.key] as unknown[]).push(v);
		return true;
	}
	if (/^\s/.test(line)) return false;
	fm.key = null;
	fm.mode = 'none';
	let key: string;
	let value: string;
	if (line[0] === '"' || line[0] === "'") {
		const q = parseQuoted(line, 0);
		if (!q) return false;
		const m = /^[ \t]*:(?:[ \t]+(.*))?$/.exec(line.slice(q.end));
		if (!m) return false;
		key = q.value;
		value = (m[1] ?? '').trim();
	} else {
		const m = /^(.*?)[ \t]*:(?:[ \t]+(.*))?$/.exec(line);
		if (!m) return false;
		key = m[1]!;
		value = (m[2] ?? '').trim();
		if (key === '' || /^[[\]{},&*!|>%@`]/.test(key)) return false;
	}
	if (Object.prototype.hasOwnProperty.call(fm.props, key)) return false;
	if (value === '' || value.startsWith('#')) {
		fm.props[key] = null;
		fm.key = key;
		return true;
	}
	const block = /^([|>][+-]?[1-9]?|[|>][1-9]?[+-]?)(?:[ \t]+#.*)?$/.exec(value);
	if (block) {
		fm.props[key] = '';
		fm.key = key;
		fm.mode = 'block';
		fm.style = block[1]!;
		fm.indent = -1;
		fm.lines = [];
		return true;
	}
	const v = parseValue(value);
	if (v === BAD) return false;
	fm.props[key] = v;
	return true;
}

/** The frontmatter closed: finish a pending block scalar. */
export function fmFinish(fm: FmState): void {
	if (fm.mode === 'block') endBlock(fm);
	fm.key = null;
	fm.mode = 'none';
}

function strings(v: unknown, out: string[], depth = 0): void {
	if (typeof v === 'string') out.push(v);
	else if (Array.isArray(v) && depth < 32) for (const x of v) strings(x, out, depth + 1);
}

/** Tags from `tags`/`tag`, and links from `[[x]]` in any string value. */
export function fmFacts(props: Record<string, unknown>, tag: (t: string) => void, link: (t: string) => void): void {
	for (const [k, v] of Object.entries(props)) {
		const lk = k.toLowerCase();
		if (lk === 'tags' || lk === 'tag') {
			const items = Array.isArray(v) ? v : [v];
			for (const item of items) {
				if (typeof item !== 'string' && typeof item !== 'number') continue;
				for (const part of String(item).split(/[\s,]+/)) {
					const t = part.replace(/^#+/, '');
					if (validTag(t)) tag(t);
				}
			}
		}
		const all: string[] = [];
		strings(v, all);
		for (const s of all) {
			for (const m of s.matchAll(/\[\[([^[\]]*?)\]\]/g)) {
				const raw = m[1]!.split(/[|#]/)[0]!.trim();
				const t = resolveTarget(raw, false);
				if (t) link(t);
			}
		}
	}
}
