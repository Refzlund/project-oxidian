import { frontmatterBlock, readFacts } from '@oxidian/metadata';
import { changeBetween } from '@oxidian/notes';
import type { Edit } from './widgets';

/*
	──────────────────────────────
	   Editing frontmatter lines
	──────────────────────────────
	`set-properties` changes only the lines of the properties it names, the way `toggle-task` changes one
	character: every other line, the order, comments, quoting and both list styles (`[a, b]` and one item
	per line) stay exactly as written. The edits come back as small text changes, so a person typing in the
	same note at the same moment loses nothing.

	The frontmatter is found where `@oxidian/metadata` finds it (as Obsidian does), and single values are read BY
	that package, so "the item `"a, b"`" means here what it means to every device. The lines themselves are read
	in a subset of YAML: top-level keys, `-` items at any indent, `|`/`>` block text, comments.

	→ KEY: on other YAML (a nested map, a value continued on the next line) an edit could break the frontmatter,
	  and Obsidian then shows none of its properties. So every result is read back (`editsHold`), and one that
	  isn't valid YAML, changes a property the command doesn't name, or doesn't hold what it asked is refused.

	→ GOTCHA: the order is `applyPatch`'s (`@oxidian/calendar`): remove, set, drop, add. A command that sets
	  a list and adds to it gets both.
	→ GOTCHA: a list item is matched by its value as read (`'10 minutes before'` matches `"10 minutes before"`
	  and `10 minutes before`), never by the raw line, so quoting on another device can't hide it.
*/

/** A value a command may write: text, a number, true/false, a list of texts, or null (an empty property). */
export type PropValue = string | number | boolean | string[] | null;

/** What `set-properties` asks for; property names match the note's regardless of capitals. */
export interface PropertyEdits {
	/** Properties to give a value (replacing the old one). */
	set?: Record<string, PropValue>;
	/** Properties to take out, with all their lines. */
	remove?: string[];
	/** Items to add to list properties (an item already there is not added twice). */
	add?: Record<string, string[]>;
	/** Items to take out of list properties; a list left empty is removed. */
	drop?: Record<string, string[]>;
}

/** One line of the note, without its line break, and where it starts and ends (line break included). */
interface Line {
	text: string;
	start: number;
	end: number;
}

/** How a property's value is written. */
type Kind = 'empty' | 'scalar' | 'flow' | 'block-list' | 'block-text';

/** One top-level property as found in the frontmatter, and what the command makes of it. */
interface Entry {
	/** The name, unquoted. */
	key: string;
	/** The name as written (quoted or not), kept when the line is rewritten. */
	keyText: string;
	kind: Kind;
	/** The text after `key:`, comment included. */
	raw: string;
	/** Index of the key line, and of the entry's last line (an item or a block text line). */
	first: number;
	last: number;
	/** The item lines of a block list, by index. */
	items: number[];
	/** The entry's lines after the command; null while unchanged. */
	next: string[] | null;
	/** Whether the command removed it. */
	removed: boolean;
	/** Removed because `drop` took its last item: an `add` to it in the same command puts it back in place. */
	emptied?: boolean;
}

/** A note opening a frontmatter: `---` alone on its first line (after a BOM). */
const OPENS = /^\uFEFF?---(?:\r\n|\r|\n)/;
const ITEM = /^([ \t]*-)(?:([ \t]+)(.*))?$/;
const WIKI = /^\[\[[^[\]]*\]\]$/;
const NUMBER = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;
/** The rest of what YAML 1.2 reads as a number: octal, hexadecimal, infinity and NaN. */
const OTHER_NUMBER = /^(?:0o[0-7]+|0x[0-9a-fA-F]+|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/;
const SPECIAL_WORD = /^(?:true|false|null|~)$/i;

/**
 * @description Works out the text changes that apply `edits` to a note's frontmatter.
 * @param text - the note's first segment, which devices and the server lay out to hold the whole frontmatter (one an
 *   older device cut across segments never closes here, and is refused)
 * @param edits - what to change
 * @returns the changes, last first (apply them in this order and each `at` stays right), or `'unreadable'`
 *   when the note opens a frontmatter that never closes, its frontmatter breaks lines on a lone `\r`, or the
 *   changes wouldn't do what was asked (`editsHold`)
 */
export function editProperties(text: string, edits: PropertyEdits): Edit[] | 'unreadable' {
	const bom = text.startsWith('\uFEFF') ? 1 : 0;
	const lines = splitLines(text, bom);
	const eol = lines[0]?.text.endsWith('\r') || /\r\n/.test(text.slice(0, 2000)) ? '\r\n' : '\n';
	const plain = (l: Line) => l.text.replace(/\r$/, '');
	const head = frontmatterBlock(text);
	// Lines here are split on `\n` alone, where a lone `\r` breaks one too.
	if ((!head && OPENS.test(text)) || /\r(?!\n)/.test(head)) return 'unreadable';
	const opens = head !== '';
	// The block's last line closes it.
	const blockLines = head.slice(bom).split('\n');
	const close = opens ? blockLines.length - (blockLines[blockLines.length - 1] === '' ? 2 : 1) : -1;
	const body = opens ? lines.slice(1, close).map(plain) : [];
	const entries = readEntries(body);
	const prefix = itemPrefix(body, entries);
	const found = (name: string) => entries.find((e) => !e.removed && e.key.toLowerCase() === name.toLowerCase());
	const added: Entry[] = [];
	const find = (name: string) => found(name) ?? added.find((e) => !e.removed && e.key.toLowerCase() === name.toLowerCase());

	for (const name of edits.remove ?? []) {
		const e = find(name);
		if (e) e.removed = true;
	}
	for (const [name, value] of Object.entries(edits.set ?? {})) {
		const e = find(name);
		if (e) e.next = render(e.keyText, value, styleOf(e, body, prefix), comment(e));
		else added.push(fresh(name, render(yamlKey(name), value, { flow: false, prefix }, '')));
	}
	for (const [name, items] of Object.entries(edits.drop ?? {})) {
		const e = find(name);
		if (e) dropItems(e, body, items, prefix);
	}
	for (const [name, items] of Object.entries(edits.add ?? {})) {
		const wanted = [...new Set(items.map((x) => x.trim()).filter(Boolean))];
		if (!wanted.length) continue;
		const emptied = entries.find((x) => x.emptied && x.key.toLowerCase() === name.toLowerCase());
		const e = find(name);
		if (!e && emptied) {
			// A list whose last item was dropped and one added (a moved repetition) stays where it was.
			emptied.removed = false;
			emptied.next = render(emptied.keyText, wanted, styleOf(emptied, body, prefix), comment(emptied));
		} else if (e) addItems(e, body, wanted, prefix);
		else added.push(fresh(name, render(yamlKey(name), wanted, { flow: false, prefix }, '')));
	}

	// Line offsets in the note: body line i is note line i + 1.
	const at = (i: number) => lines[i + 1];
	const out: Edit[] = [];
	for (const e of entries) {
		if (!e.removed && e.next === null) continue;
		const from = at(e.first).start;
		const to = at(e.last).end;
		const old = text.slice(from, to);
		const lineBreak = at(e.last).end > at(e.last).start + at(e.last).text.length;
		const now = e.removed ? '' : e.next!.join(eol) + (lineBreak ? eol : '');
		const c = changeBetween(old, now);
		if (c) out.push({ at: from + c.at, remove: c.remove, insert: c.insert });
	}
	const newLines = added.filter((e) => !e.removed).flatMap((e) => e.next!);
	if (newLines.length) {
		const insert = newLines.join(eol) + eol;
		if (opens) out.push({ at: lines[close].start, remove: 0, insert });
		else out.push({ at: bom, remove: 0, insert: `---${eol}${insert}---${eol}` });
	}
	out.sort((a, b) => b.at - a.at);
	return editsHold(text, out, edits) ? out : 'unreadable';
}

/**
 * @description Whether changes do what a command asks, read back as every device reads the note: the frontmatter
 *   after is valid YAML; every property the command doesn't name is as it was; each it sets holds the value set; each
 *   it adds to holds the items; each it drops from holds none of the dropped (but those it adds again); each it
 *   removes (and doesn't set or add to) is gone.
 * @param text - the note's first segment before
 * @param changes - the changes, last first
 * @param edits - the command
 */
export function editsHold(text: string, changes: Edit[], edits: PropertyEdits): boolean {
	const before = readFacts('note.md', text);
	let after = text;
	for (const c of changes) after = after.slice(0, c.at) + c.insert + after.slice(c.at + c.remove);
	const read = readFacts('note.md', after);
	if (!before.ok || !read.ok) return false;
	const was = before.value.properties;
	const now = read.value.properties;

	const named = new Set([...Object.keys(edits.set ?? {}), ...(edits.remove ?? []), ...Object.keys(edits.add ?? {}), ...Object.keys(edits.drop ?? {})].map((n) => n.toLowerCase()));
	for (const key of new Set([...Object.keys(was), ...Object.keys(now)])) {
		if (named.has(key.toLowerCase())) continue;
		if (Object.hasOwn(was, key) !== Object.hasOwn(now, key) || JSON.stringify(was[key]) !== JSON.stringify(now[key])) return false;
	}

	const valueOf = (name: string) => now[Object.keys(now).find((k) => k.toLowerCase() === name.toLowerCase()) ?? ''];
	const itemsOf = (name: string) => {
		const v = valueOf(name);
		return v === undefined || v === null ? [] : (Array.isArray(v) ? v : [v]).map(itemText);
	};
	const listed = (record: Record<string, unknown> | undefined, name: string) => Object.keys(record ?? {}).some((n) => n.toLowerCase() === name.toLowerCase());
	// A property the line editor didn't find (written in YAML it doesn't read, `? key`) would stay, silently.
	for (const name of edits.remove ?? []) {
		if (listed(edits.set, name) || listed(edits.add, name)) continue;
		if (Object.keys(now).some((k) => k.toLowerCase() === name.toLowerCase())) return false;
	}
	for (const [name, value] of Object.entries(edits.set ?? {})) {
		if (listed(edits.add, name) || listed(edits.drop, name)) continue;
		if (JSON.stringify(valueOf(name) ?? null) !== JSON.stringify(value)) return false;
	}
	for (const [name, items] of Object.entries(edits.add ?? {})) {
		const held = itemsOf(name);
		if (items.some((x) => x.trim() && !held.includes(x.trim()))) return false;
	}
	for (const [name, items] of Object.entries(edits.drop ?? {})) {
		const held = itemsOf(name);
		const again = Object.entries(edits.add ?? {}).filter(([n]) => n.toLowerCase() === name.toLowerCase()).flatMap(([, xs]) => xs.map((x) => x.trim()));
		if (items.some((x) => !again.includes(x.trim()) && held.includes(x.trim()))) return false;
	}
	return true;
}

/** The note's lines from `from` on, each with its offsets. */
function splitLines(text: string, from: number): Line[] {
	const out: Line[] = [];
	let start = from;
	while (start < text.length) {
		const nl = text.indexOf('\n', start);
		const end = nl < 0 ? text.length : nl + 1;
		out.push({ text: text.slice(start, nl < 0 ? text.length : nl), start, end });
		start = end;
	}
	return out;
}

/** The frontmatter's top-level properties, read line by line as `@oxidian/metadata` reads them. */
function readEntries(body: string[]): Entry[] {
	const out: Entry[] = [];
	let current: Entry | null = null;
	let blockIndent = -1;
	body.forEach((line, i) => {
		if (current?.kind === 'block-text') {
			const indent = line.length - line.trimStart().length;
			if (line.trim() === '') return;
			if (blockIndent < 0 && indent > 0) blockIndent = indent;
			if (indent > 0 && indent >= blockIndent) {
				current.last = i;
				return;
			}
		}
		const t = line.trim();
		if (t === '' || t.startsWith('#')) return;
		if (ITEM.test(line)) {
			if (!current) return;
			if (current.kind === 'empty') current.kind = 'block-list';
			if (current.kind === 'block-list') {
				current.items.push(i);
				current.last = i;
			}
			return;
		}
		if (/^\s/.test(line)) return;
		const key = keyOf(line);
		if (!key) {
			current = null;
			return;
		}
		const value = key.raw.trim();
		const kind: Kind =
			value === '' || value.startsWith('#')
				? 'empty'
				: /^[|>][+-]?[1-9]?[+-]?(?:[ \t]+#.*)?$/.test(value)
					? 'block-text'
					: value.startsWith('[') && !WIKI.test(value.replace(/[ \t]+#.*$/, ''))
						? 'flow'
						: 'scalar';
		current = { key: key.key, keyText: key.keyText, kind, raw: key.raw, first: i, last: i, items: [], next: null, removed: false };
		blockIndent = -1;
		out.push(current);
	});
	return out;
}

/** A key line's name (unquoted and as written) and the text after its colon; null if it isn't one. */
function keyOf(line: string): { key: string; keyText: string; raw: string } | null {
	if (line[0] === '"' || line[0] === "'") {
		const q = quotedEnd(line, 0);
		if (q < 0) return null;
		const m = /^[ \t]*:(?:[ \t]+(.*))?$/.exec(line.slice(q));
		if (!m) return null;
		const key = scalarValue(line.slice(0, q));
		return { key: typeof key === 'string' ? key : line.slice(1, q - 1), keyText: line.slice(0, q), raw: m[1] ?? '' };
	}
	const m = /^(.*?)[ \t]*:(?:[ \t]+(.*))?$/.exec(line);
	if (!m || m[1] === '' || /^[[\]{},&*!|>%@`]/.test(m[1])) return null;
	return { key: m[1], keyText: m[1], raw: m[2] ?? '' };
}

/** Where a quoted text starting at `s[i]` ends (just past its closing quote), or -1. */
function quotedEnd(s: string, i: number): number {
	const q = s[i];
	for (let j = i + 1; j < s.length; j++) {
		if (q === "'" && s[j] === "'") {
			if (s[j + 1] === "'") j++;
			else return j + 1;
		} else if (q === '"' && s[j] === '\\') j++;
		else if (q === '"' && s[j] === '"') return j + 1;
	}
	return -1;
}

/**
 * A single value as `@oxidian/metadata` reads it (`"a, b"` → `a, b`, `5` → 5, `"[[Work]]"` → `[[Work]]`, where
 * `[[Work]]` unquoted is a list in a list, as YAML reads it), so matching and comparing use the same reading as
 * every device. Unreadable text is taken as written.
 */
export function scalarValue(raw: string): unknown {
	const r = readFacts('x.md', `---\nk: ${raw}\n---\n`);
	if (!r.ok || !('k' in r.value.properties)) return raw.trim();
	return r.value.properties.k;
}

/** A value as list items compare it: `listOf`'s reading (text, trimmed). */
const itemText = (value: unknown): string => (value === null || value === undefined ? '' : String(value).trim());

/** The items of a one-line flow list `[a, "b, c", [[x]]]` as written (trimmed), and the comment after it. */
function flowItems(raw: string): { items: string[]; comment: string } | null {
	const start = raw.indexOf('[');
	if (start < 0) return null;
	const items: string[] = [];
	let depth = 0;
	let piece = '';
	for (let j = start; j < raw.length; j++) {
		const c = raw[j];
		if (c === '"' || c === "'") {
			const end = quotedEnd(raw, j);
			if (end < 0) return null;
			piece += raw.slice(j, end);
			j = end - 1;
			continue;
		}
		if (c === '[') {
			depth++;
			if (depth === 1) continue;
		} else if (c === ']') {
			depth--;
			if (depth === 0) {
				if (piece.trim() || items.length) items.push(piece.trim());
				const rest = raw.slice(j + 1);
				if (!/^[ \t]*(?:#.*)?$/.test(rest)) return null;
				return { items: items.filter((x, i) => x !== '' || i < items.length - 1), comment: rest.trim() };
			}
		} else if (c === ',' && depth === 1) {
			items.push(piece.trim());
			piece = '';
			continue;
		}
		piece += c;
	}
	return null;
}

/** The comment written after a one-line value (`Start: 2026-12-11 # moved`), kept when the value changes. */
function comment(e: Entry): string {
	if (e.kind === 'flow') return flowItems(e.raw)?.comment ?? '';
	const raw = e.raw.trim();
	if (raw.startsWith('#')) return raw;
	if (raw[0] === '"' || raw[0] === "'") {
		const end = quotedEnd(raw, 0);
		return end < 0 ? '' : raw.slice(end).trim();
	}
	return /[ \t](#.*)$/.exec(raw)?.[1] ?? '';
}

/** How a list is written for this property: as it was, or one item per line. */
function styleOf(e: Entry, body: string[], prefix: string): { flow: boolean; prefix: string } {
	if (e.kind === 'flow') return { flow: true, prefix };
	if (e.kind === 'block-list') return { flow: false, prefix: ITEM.exec(body[e.items[0]])![1] + ' ' };
	return { flow: false, prefix };
}

/** How new list items are written: as the frontmatter's first block list writes its items, else `  - `. */
function itemPrefix(body: string[], entries: Entry[]): string {
	const list = entries.find((e) => e.kind === 'block-list');
	if (!list) return '  - ';
	const m = ITEM.exec(body[list.items[0]])!;
	return m[1] + (m[2] ?? ' ');
}

/** A new entry made by the command. */
function fresh(name: string, next: string[]): Entry {
	return { key: name, keyText: yamlKey(name), kind: 'empty', raw: '', first: -1, last: -1, items: [], next, removed: false };
}

/** The lines of a property holding `value`, keeping the name as written and a comment after it. */
function render(keyText: string, value: PropValue, style: { flow: boolean; prefix: string }, note: string): string[] {
	const tail = note ? ` ${note}` : '';
	if (!Array.isArray(value)) {
		const v = value === null ? '' : typeof value === 'string' ? yamlString(value) : String(value);
		return [`${keyText}:${v === '' ? '' : ' ' + v}${tail}`];
	}
	if (!value.length) return [`${keyText}: []${tail}`];
	if (style.flow) return [`${keyText}: [${value.map((x) => yamlString(x, true)).join(', ')}]${tail}`];
	return [`${keyText}:${tail}`, ...value.map((x) => style.prefix + yamlString(x))];
}

/** The entry's current lines (its new ones if the command already changed it). */
function linesOf(e: Entry, body: string[]): string[] {
	return e.next ?? body.slice(e.first, e.last + 1);
}

/** The values of an entry as a list (`listOf`'s reading), from its current lines. */
function listValues(e: Entry, body: string[]): { raws: string[]; values: string[] } {
	const lines = linesOf(e, body);
	const raw = keyOf(lines[0])?.raw ?? '';
	const value = raw.trim();
	if (value === '' || value.startsWith('#')) {
		const raws = lines.slice(1).map((l) => ITEM.exec(l)?.[3]).filter((x): x is string => x !== undefined);
		return { raws, values: raws.map((r) => itemText(scalarValue(r))) };
	}
	if (value.startsWith('[') && !WIKI.test(value.replace(/[ \t]+#.*$/, ''))) {
		const raws = flowItems(raw)?.items ?? [];
		return { raws, values: raws.map((r) => itemText(scalarValue(r))) };
	}
	if (/^[|>]/.test(value)) {
		const text = lines.slice(1).map((l) => l.trim()).join(' ');
		return { raws: [yamlString(text)], values: [text] };
	}
	return { raws: [value.replace(/[ \t]+#.*$/, '')], values: [itemText(scalarValue(value))] };
}

/** Takes items out of a list property, line by line; a list left empty is removed, as `applyPatch` does. */
function dropItems(e: Entry, body: string[], items: string[], prefix: string): void {
	const gone = new Set(items.map((x) => x.trim()));
	if (e.next === null && e.kind === 'block-list') {
		const keep = e.items.filter((i) => !gone.has(itemText(scalarValue(ITEM.exec(body[i])![3] ?? ''))));
		if (keep.length === e.items.length) return;
		if (!keep.length) {
			e.removed = e.emptied = true;
			return;
		}
		// Only the dropped item lines go; comments and blank lines between the others stay.
		const dropped = new Set(e.items.filter((i) => !keep.includes(i)));
		e.next = body.slice(e.first, e.last + 1).filter((_, k) => !dropped.has(e.first + k));
		while (e.next.length && e.next[e.next.length - 1].trim() === '') e.next.pop();
		return;
	}
	const { raws, values } = listValues(e, body);
	const kept = raws.filter((_, i) => !gone.has(values[i]));
	if (kept.length === raws.length) return;
	if (!kept.length) {
		e.removed = e.emptied = true;
		return;
	}
	const lines = linesOf(e, body);
	const key = keyOf(lines[0])!;
	if (e.next === null && e.kind === 'flow') {
		const note = flowItems(key.raw)?.comment;
		e.next = [`${key.keyText}: [${kept.join(', ')}]${note ? ' ' + note : ''}`];
	} else e.next = [`${key.keyText}:`, ...kept.map((r) => prefix + r)];
}

/** Adds items to a list property after its last item, leaving the lines already there as they are. */
function addItems(e: Entry, body: string[], items: string[], prefix: string): void {
	const { raws, values } = listValues(e, body);
	const missing = items.filter((x) => !values.includes(x));
	if (!missing.length) return;
	const lines = linesOf(e, body);
	const key = keyOf(lines[0])!;
	const value = key.raw.trim();
	if (value.startsWith('[') && !WIKI.test(value.replace(/[ \t]+#.*$/, '')) && lines.length === 1) {
		const parsed = flowItems(key.raw);
		const note = parsed?.comment;
		e.next = [`${key.keyText}: [${[...raws, ...missing.map((x) => yamlString(x, true))].join(', ')}]${note ? ' ' + note : ''}`];
		return;
	}
	if (value === '' || value.startsWith('#')) {
		const itemLine = lines.slice(1).find((l) => ITEM.test(l));
		const own = itemLine ? ITEM.exec(itemLine)![1] + ' ' : prefix;
		e.next = [...lines, ...missing.map((x) => own + yamlString(x))];
		return;
	}
	// One value (or block text) becomes a list holding it and the new items.
	e.next = [`${key.keyText}:`, ...[...raws, ...missing.map((x) => yamlString(x))].map((r) => prefix + r)];
}

/** A property name as YAML: plain when it's letters, digits, spaces, `_` and `-`, quoted otherwise. */
export const yamlKey = (k: string): string => (/^[A-Za-z0-9][A-Za-z0-9 _-]*$/.test(k) && k === k.trim() ? k : quote(k));

/**
 * @description Writes a text so YAML reads it back as exactly that text: plain when that's safe (dates,
 * words, addresses), double-quoted when it could be read as something else.
 * @param s - the text
 * @param inFlow - inside `[a, b]`, where `,` `[` `]` `{` `}` also need quotes
 * @example yamlString('a: b # c') // '"a: b # c"'
 */
export function yamlString(s: string, inFlow = false): string {
	const risky =
		s === '' ||
		s !== s.trim() ||
		/[\u0000-\u001f\u007f]/.test(s) ||
		/^[-?:,[\]{}#&*!|>'"%@`]/.test(s) ||
		/:[ \t]|:$|[ \t]#/.test(s) ||
		SPECIAL_WORD.test(s) ||
		NUMBER.test(s) ||
		OTHER_NUMBER.test(s) ||
		(inFlow && /[,[\]{}]/.test(s));
	return risky ? quote(s) : s;
}

/** A double-quoted YAML text, escaped the way `@oxidian/metadata` reads it back. */
function quote(s: string): string {
	let out = '"';
	for (const c of s) {
		if (c === '"') out += '\\"';
		else if (c === '\\') out += '\\\\';
		else if (c === '\n') out += '\\n';
		else if (c === '\t') out += '\\t';
		else if (c === '\r') out += '\\r';
		else if (c < ' ' || c === '\u007f') out += '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0');
		else out += c;
	}
	return out + '"';
}

/**
 * @description The frontmatter lines for a property, as a new note writes them (lists one item per line).
 * @param name - the property's name
 * @param value - its value
 */
export function propertyLines(name: string, value: PropValue): string[] {
	return render(yamlKey(name), value, { flow: false, prefix: '  - ' }, '');
}
