import type { FileFacts, InText, ParseError, Result } from './state';

/**
 * The version of what this package reads from a note's text: raised whenever some text reads differently, which
 * makes facts kept from an older version stale, so the server reads every stored note again (server
 * facts-reread.ts). Kept with the facts as `reader` (`stamp`). 2: frontmatter read as Obsidian 1.15.1 reads it,
 * as YAML. 3: a frontmatter Obsidian's reader throws on leaves the note no metadata, as in Obsidian; facts carry
 * `reader`.
 * → NOTE: `saysPrivate`, `shows` and `inText` came with none of their own: they change nothing a view reads, and the server
 *   reads the notes again by itself for them (facts-reread.ts).
 */
export const FACTS_READER = 3;

/** The reader version kept with facts (FACTS_READER); none on facts kept before version 3. */
type Stamp = { reader?: number };

/** Kept for a file whose facts couldn't be read: why, whether something in its block says that it's Private all the same, the files it shows, and what only its text has (see ParseError). */
type Unread<E extends string> = { error: E; saysPrivate?: true; offTop?: true; shows?: string[]; inText?: InText };

/**
 * A file's facts as the server keeps them (JSON): what was read; `{ error }` when nothing could be; or, for a note
 * whose frontmatter gives no properties (not valid YAML, not a mapping, or a text Obsidian's reader throws on),
 * what Obsidian keeps of it beside `error: 'frontmatter'`. Beside an `error`, `saysPrivate` when the note says that
 * all the same. Each with the reader version that read it (`reader`).
 * → KEY: that last keeps `error`, so every reader that only knows `{ error }` (access, sharing rules, privacy)
 *   keeps failing closed for such a note; a view asks `viewFacts`, which reads it as Obsidian does.
 */
export type StoredFacts = (FileFacts | Unread<string> | (FileFacts & Unread<'frontmatter'>)) & Stamp;

/** Facts as a view reads them (`viewFacts`), with the reader version that read them when one was kept. */
export type ViewFacts = FileFacts & Stamp;

/**
 * @description Facts with this reader's version (FACTS_READER) as `reader`, last, so a later reader can tell facts
 *   read by an older one. Every facts text the server keeps from a reader is stamped by this.
 * @param facts - facts as read
 */
export function stamp<T extends object>(facts: T): T & { reader: number } {
	return { ...facts, reader: FACTS_READER };
}

/**
 * @description The facts to keep for a read (see StoredFacts), stamped with this reader's version.
 * @param read - what a facts reader found
 * @example storedFacts(readFacts('a.md', '---\na: [\n---\n#t')) // { error: 'frontmatter', properties: {}, tags: ['t'], …, reader: 3 }
 */
export function storedFacts(read: Result<FileFacts, ParseError>): StoredFacts {
	if (read.ok) return stamp(read.value);
	const { error, saysPrivate, offTop, shows, inText, facts } = read.error;
	const unread = { error, ...(saysPrivate && { saysPrivate }), ...(offTop && { offTop }), ...(shows && { shows }), ...(inText && { inText }) };
	return stamp(facts ? { ...unread, ...facts } : unread);
}

/**
 * @description The facts a view (a subscription, a filter for the phone) matches a file by: its facts; for a note
 *   whose frontmatter gives no properties, or whose properties aren't at its top (see StoredFacts), what Obsidian keeps of it; null when none could be
 *   read. With `reader` as kept (absent on facts from before it was). Never for access, which fails closed on any
 *   `error`.
 * @param stored - a file's kept facts, parsed from JSON
 */
export function viewFacts(stored: unknown): ViewFacts | null {
	if (!stored || typeof stored !== 'object') return null;
	if (!('error' in stored)) return stored as ViewFacts;
	const s = stored as Partial<ViewFacts> & { error: unknown; offTop?: true };
	if (s.error !== 'frontmatter' || !Array.isArray(s.tags) || !Array.isArray(s.links) || !Array.isArray(s.embeds)) return null;
	const facts: ViewFacts = { properties: (s.offTop && s.properties) || {}, tags: s.tags, links: s.links, embeds: s.embeds, hasCode: s.hasCode === true };
	if (typeof s.reader === 'number') facts.reader = s.reader;
	return facts;
}
