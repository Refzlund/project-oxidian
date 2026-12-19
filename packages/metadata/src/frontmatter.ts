import { isAlias, isCollection, isMap, isPair, isScalar, isSeq, parseDocument, YAMLError, type DocumentOptions, type ParseOptions, type SchemaOptions } from 'yaml';
import { markdownLinkAddress } from './markdown-link';
import { FM_SIZE_MAX } from './state';

/*
	──────────────────────────────
	  Frontmatter, as Obsidian reads it
	──────────────────────────────
	Obsidian 1.15.1's metadata cache (`worker.js` and `app.js` in `obsidian-1.15.1.asar`):
	- finds the frontmatter in the note with every line break made `\n` and one leading BOM dropped: the text starts
	  `---\n`, and the frontmatter ends at the first line that starts `---`, whatever follows on it (that rest is
	  the body's). With no such line there is no frontmatter: every line is the body's. `...` doesn't end it.
	- reads it with the `yaml` package, `parse(text, null, {})`, after a faster reader for simple YAML that answers
	  the same or defers: YAML 1.2, core schema, unique keys, at most 100 alias uses. On any error the note has no
	  properties and is otherwise read as usual. Only a mapping gives properties.
	- reads tags from the first `tags` key (any case), and links from texts that are one whole `[[…]]` or a markdown
	  link to a note, anywhere in the properties (parseFrontMatterTags, and its frontmatter links, `sa`).
	- throws reading a text that matches its markdown-link pattern with no address (`[x]()`, `[x]( )`): `sa` reads
	  `.startsWith` of the missing address. The worker catches it and posts null, so the note has no metadata at
	  all: no properties, and none of its tags or links, the body's included (`breaksObsidianReader`).

	→ KEY: the same package and options, with three guards against a note made to cost the Worker minutes, since
	  yaml's checks of unique keys and aliases take time growing with the square of their count: unique keys are
	  checked here in one pass, YAML 1.1 tags (`!!set`, `!!omap`, `!!pairs`, `!!binary`, `!!timestamp`, `!!merge`)
	  are read as if untagged, and YAML with more than ANCHORS_MAX anchors and aliases, or nested deeper than
	  DEPTH_MAX, isn't read (too large, as a frontmatter past FM_SIZE_MAX).
	→ NOTE: a fourth, for links: Obsidian's markdown-link pattern is matched in one pass (markdown-link.ts), since
	  the pattern itself can take minutes over one short text.
	→ NOTE: a fifth, for typing: every edit reads the whole note again (server notes.ts, segments.ts), so a
	  frontmatter read lately is remembered with what it read as (`readProperties`), and typing in the body never
	  reads the YAML again; FM_SIZE_MAX bounds a keystroke inside the frontmatter.
	→ GOTCHA: properties are kept as JSON, and Obsidian keeps what yaml gives it: there `.inf` and `.nan` are
	  Infinity and NaN (here null), and `!!timestamp`, `!!set` and `!!binary` values are a Date, a Set and bytes
	  (here read as untagged: a text, a map, a text). A filter comparing such a value may answer otherwise than
	  Obsidian does.
	→ NOTE: YAML that is a text or a list (`private:true`, no space, is a text) gives no properties, as in Obsidian,
	  but reads as `invalid` rather than as a note with none: nothing in it may be taken for "no `private`".
*/

/** Obsidian's options (all yaml's defaults), but for the guards above and no warnings logged; errors still throw. */
const YAML_OPTIONS: ParseOptions & DocumentOptions & SchemaOptions = { logLevel: 'error', prettyErrors: false, resolveKnownTags: false, uniqueKeys: false };
/** Most anchors and aliases read: yaml finds each alias's anchor by a walk past every anchor and alias before it. */
const ANCHORS_MAX = 200;
/** Deepest nesting read: far past any hand-made frontmatter, and short of any runtime's stack. */
const DEPTH_MAX = 256;

/** Why YAML gave no value: it isn't valid YAML (`message`: the parser's first line), or it is `too-large` to read. */
type YamlRefused = { ok: false; error: 'invalid'; message: string } | { ok: false; error: 'too-large' };

/** YAML read into a value (`readYaml`), or why not. */
export type YamlRead = { ok: true; value: unknown } | YamlRefused;

/**
 * A frontmatter's properties, or why there are none: `invalid` YAML, or YAML that isn't a mapping (Obsidian shows
 * none for either), or `too-large` to read.
 */
export type PropertiesRead = { ok: true; properties: Record<string, unknown> } | YamlRefused;

const TOO_LARGE = { ok: false, error: 'too-large' } as const;
const invalid = (message: string): YamlRefused => ({ ok: false, error: 'invalid', message: message.split('\n')[0]! });

/**
 * @description Reads YAML as Obsidian 1.15.1 reads a frontmatter (yaml's `parse` with its defaults), with the
 *   guards in the banner, so that it costs time in step with its length. The server reads a base with it too
 *   (server base-facts.ts), so a base and a note's frontmatter read alike.
 * @param text - one YAML document
 * @returns its value (null for empty YAML; it holds a cycle where an alias sits inside what it names), or why
 *   there is none
 * @example readYaml('views: []') // { ok: true, value: { views: [] } }
 * @example readYaml('a: 1\na: 2') // { ok: false, error: 'invalid', message: 'Map keys must be unique' }
 */
export function readYaml(text: string): YamlRead {
	const doc = parseDocument(text, YAML_OPTIONS);
	const error = doc.errors[0];
	if (error) return invalid(error.message);
	const shape = shapeOf(doc.contents);
	if (shape === 'duplicate-key') return invalid('Map keys must be unique');
	if (shape === 'too-large') return TOO_LARGE;

	try {
		return { ok: true, value: doc.toJS() };
	} catch (e) {
		// What `parse` throws past composing: an alias with no anchor before it, or more alias uses than it allows.
		if (e instanceof ReferenceError || e instanceof YAMLError) return invalid(e.message);
		throw e;
	}
}

/**
 * @description Reads a frontmatter's YAML into properties as Obsidian 1.15.1 does (see the banner).
 * @param text - the frontmatter between its opening and closing lines, line breaks as `\n`
 * @returns the properties (none for empty YAML), or why there are none: `invalid` also for YAML that is a text or
 *   a list, which Obsidian shows no properties for either
 * @example readProperties('meta:\n  source: x') // { ok: true, properties: { meta: { source: 'x' } } }
 * @example readProperties('a: 1\na: 2') // { ok: false, error: 'invalid', message: 'Map keys must be unique' }
 */
export function readProperties(text: string): PropertiesRead {
	if (text.length > FM_SIZE_MAX) return TOO_LARGE;
	let read = text.length < REMEMBER_MIN ? undefined : remembered.get(text);
	if (read !== undefined) {
		// Read last, so forgotten last.
		remembered.delete(text);
		remembered.set(text, read);
	} else {
		read = propertiesJson(text);
		if (text.length >= REMEMBER_MIN) remember(text, read);
	}
	// A copy each time: a caller may change what it is given, and the next reader must not see that.
	return read.ok ? { ok: true, properties: JSON.parse(read.json) as Record<string, unknown> } : read;
}

/** A frontmatter's properties as JSON, or why there are none (`readProperties`, which reads them from this). */
type PropertiesJson = { ok: true; json: string } | YamlRefused;

/** `readProperties`, but its properties as JSON. */
function propertiesJson(text: string): PropertiesJson {
	const read = readYaml(text);
	if (!read.ok) return read;

	const value = read.value;
	if (value === null) return { ok: true, json: '{}' };
	// A text or a list (`private:true` with no space is one text): Obsidian shows no properties, as for invalid YAML,
	// and like invalid YAML it says nothing a reader may take as "no `private`".
	if (typeof value !== 'object' || Array.isArray(value)) return invalid('YAML that is not a mapping of properties');
	const json = jsonWithin(value, FM_SIZE_MAX);
	return json === null ? TOO_LARGE : { ok: true, json };
}

/** Frontmatters shorter than this are read again each time: that costs less than remembering them. */
const REMEMBER_MIN = 1024;
/** Most characters remembered, frontmatters and their JSON together: a few large frontmatters being typed in. */
const REMEMBERED_MAX = 1 << 20;
/** Frontmatters read lately and what they read as, the last read last (see the banner: typing). */
const remembered = new Map<string, PropertiesJson>();
let rememberedChars = 0;

/** Keeps what a frontmatter read as, forgetting the longest-unread ones past REMEMBERED_MAX. */
function remember(text: string, read: PropertiesJson): void {
	const cost = (t: string, r: PropertiesJson) => t.length + (r.ok ? r.json.length : 0);
	remembered.set(text, read);
	rememberedChars += cost(text, read);
	for (const [t, r] of remembered) {
		if (rememberedChars <= REMEMBERED_MAX || t === text) break;
		remembered.delete(t);
		rememberedChars -= cost(t, r);
	}
}

/**
 * Whether a document has a map with a key written twice (yaml's `uniqueKeys`: two scalar keys of the same value;
 * NaN is never one), or is too large to read (ANCHORS_MAX, DEPTH_MAX). One pass, without recursion.
 */
function shapeOf(root: unknown): 'ok' | 'duplicate-key' | 'too-large' {
	const stack: [unknown, number][] = [[root, 0]];
	let anchors = 0;
	while (stack.length) {
		const [node, depth] = stack.pop()!;
		if (depth > DEPTH_MAX) return 'too-large';
		const anchored = isAlias(node) || ((isScalar(node) || isCollection(node)) && !!node.anchor);
		if (anchored && ++anchors > ANCHORS_MAX) return 'too-large';

		if (isMap(node)) {
			const keys = new Set<unknown>();
			for (const pair of node.items) {
				const key = pair.key;
				if (isScalar(key) && !Number.isNaN(key.value)) {
					if (keys.has(key.value)) return 'duplicate-key';
					keys.add(key.value);
				}
				stack.push([pair.key, depth + 1], [pair.value, depth + 1]);
			}
		} else if (isSeq(node)) for (const item of node.items) stack.push([item, depth + 1]);
		else if (isPair(node)) stack.push([node.key, depth + 1], [node.value, depth + 1]);
	}
	return 'ok';
}

/** Thrown out of JSON.stringify to stop it once its estimate passes the limit (`jsonWithin`). */
class TooLong extends Error {}

/**
 * @description A value as JSON, or null when that would be over `max` characters or can't be JSON: an alias
 *   inside the node it names makes a cycle, which Obsidian keeps. Stops as soon as an estimate passes `max`, so
 *   aliases repeating a large value cost no more than `max`.
 * @param max - the most characters the JSON may have
 */
export function jsonWithin(value: unknown, max: number): string | null {
	let estimate = 0;
	try {
		const json = JSON.stringify(value, (key, item: unknown) => {
			estimate += key.length + (typeof item === 'string' ? item.length : 0) + 4;
			if (estimate > max) throw new TooLong();
			return item;
		});
		return json.length > max ? null : json;
	} catch (e) {
		if (e instanceof TooLong || e instanceof TypeError) return null;
		throw e;
	}
}

/** The key Obsidian reads tags from: the first own key matching it, in the properties' order. */
const TAGS_KEY = /^tags$/i;

/**
 * @description Tags from properties as Obsidian's parseFrontMatterTags reads them: from the first `tags` key (any
 *   case), its text or its list's texts, each trimmed, keeping those with no space; each without one leading `#`.
 *   Never from `tag`, never split on commas, never a number.
 * @param properties - a note's properties
 * @returns the tags as written (the reader dedupes them, any case)
 * @example frontmatterTags({ Tags: ['#a', 'b c', 'd,e', 7, '2024'] }) // ['a', 'd,e', '2024']
 */
export function frontmatterTags(properties: Record<string, unknown>): string[] {
	const key = Object.keys(properties).find((k) => TAGS_KEY.test(k));
	const value = key === undefined ? undefined : properties[key];
	if (!value) return [];
	const texts = typeof value === 'string' ? [value] : Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : [];
	return texts
		.map((t) => t.trim())
		.filter((t) => t !== '' && !t.includes(' '))
		.map((t) => (t.startsWith('#') ? t.slice(1) : t));
}

/** A link target as Obsidian writes one: no-break spaces made spaces, trimmed, letters composed (NFC). */
const linkText = (s: string): string => s.replace(/\u00A0/g, ' ').trim().normalize('NFC');

/**
 * @description The note a frontmatter text links to, as Obsidian reads its frontmatter links: a text that is one
 *   whole `[[target|alias]]`, or a markdown link `[text](target)` to a note (no scheme, or `./`/`../`), decoded.
 *   The target without its `#heading`, as a note's other links; null when the text is no such link or names no note.
 * @example frontmatterLink('[[Projects/Plan#Goals|plan]]') // 'Projects/Plan'
 * @example frontmatterLink('[[a]] and [[b]]') // 'a]] and [[b' (one whole link, as Obsidian reads it)
 */
export function frontmatterLink(text: string): string | null {
	let target: string;
	if (text.startsWith('[[') && text.endsWith(']]')) {
		const inner = text.slice(2, -2);
		const bar = inner.indexOf('|');
		target = (bar > 0 ? inner.slice(0, bar) : inner).trim();
		if (target.endsWith('\\')) target = target.slice(0, -1);
	} else if (text.startsWith('[') && text.endsWith(')')) {
		let address = markdownLinkAddress(text);
		// `[text]()` (null): Obsidian's reader throws on it, and the note has no metadata (`breaksObsidianReader`).
		if (address === undefined || address === null) return null;
		if (address.startsWith('<') && address.endsWith('>')) address = address.slice(1, -1).trim();
		if (!address.startsWith('./') && !address.startsWith('../') && address.includes(':')) return null;
		target = decodeUriOr(address);
	} else return null;
	const path = linkText(target);
	const hash = path.indexOf('#');
	return (hash < 0 ? path : path.slice(0, hash)) || null;
}

/** `decodeURI`, or the text as it is when it isn't valid percent-encoding (as Obsidian). */
function decodeUriOr(s: string): string {
	try {
		return decodeURI(s);
	} catch (e) {
		if (e instanceof URIError) return s;
		throw e;
	}
}

/**
 * @description Whether Obsidian's metadata reader throws on these properties (see the banner): a text, in maps and
 *   lists at any depth, that starts `[`, ends `)` and matches Obsidian's markdown-link pattern with no address. The
 *   note then has no metadata at all in Obsidian.
 * @param properties - the properties as read (JSON values)
 * @example breaksObsidianReader({ see: ['[x]( )'] }) // true
 * @example breaksObsidianReader({ see: '[x](Plan)' }) // false
 */
export function breaksObsidianReader(properties: Record<string, unknown>): boolean {
	const stack: unknown[] = [properties];
	while (stack.length) {
		const value = stack.pop();
		if (typeof value === 'string') {
			if (value.startsWith('[') && value.endsWith(')') && markdownLinkAddress(value) === null) return true;
		} else if (value && typeof value === 'object') {
			for (const item of Array.isArray(value) ? value : Object.values(value)) stack.push(item);
		}
	}
	return false;
}

/**
 * @description Reports the tags and links of a note's properties as Obsidian reads them from its frontmatter:
 *   `frontmatterTags`, and `frontmatterLink` of every text in them, in maps and lists at any depth.
 * @param properties - the properties as read (JSON values)
 * @param tag - called with each tag
 * @param link - called with each link target
 */
export function fmFacts(properties: Record<string, unknown>, tag: (t: string) => void, link: (t: string) => void): void {
	for (const t of frontmatterTags(properties)) tag(t);
	const stack: unknown[] = [properties];
	while (stack.length) {
		const value = stack.pop();
		if (typeof value === 'string') {
			const target = frontmatterLink(value);
			if (target) link(target);
		} else if (value && typeof value === 'object') {
			// Last first, so the stack hands them out in the order written.
			const items = Array.isArray(value) ? value : Object.values(value);
			for (let i = items.length - 1; i >= 0; i--) stack.push(items[i]);
		}
	}
}
