import type { FileFacts, ParseError, Result } from './state';

/**
 * A file's facts as the server keeps them (JSON): what was read; `{ error }` when nothing could be; or, for a note
 * whose frontmatter gives no properties (not valid YAML, or not a mapping), everything else read from it beside
 * `error: 'frontmatter'`.
 * → KEY: that last keeps `error`, so every reader that only knows `{ error }` (access, sharing rules, privacy)
 *   keeps failing closed for such a note; a view asks `viewFacts`, which reads it as Obsidian does.
 */
export type StoredFacts = FileFacts | { error: string } | (FileFacts & { error: 'frontmatter' });

/**
 * @description The facts to keep for a read (see StoredFacts).
 * @param read - what a facts reader found
 * @example storedFacts(readFacts('a.md', '---\na: [\n---\n#t')) // { error: 'frontmatter', properties: {}, tags: ['t'], … }
 */
export function storedFacts(read: Result<FileFacts, ParseError>): StoredFacts {
	if (read.ok) return read.value;
	const { error, facts } = read.error;
	return facts ? { error, ...facts } : { error };
}

/**
 * @description The facts a view (a subscription, a filter for the phone) matches a file by: its facts; for a note
 *   whose frontmatter gives no properties (see StoredFacts), the rest of them, as Obsidian shows it; null when none
 *   could be read. Never for access, which fails closed on any `error`.
 * @param stored - a file's kept facts, parsed from JSON
 */
export function viewFacts(stored: unknown): FileFacts | null {
	if (!stored || typeof stored !== 'object') return null;
	if (!('error' in stored)) return stored as FileFacts;
	const s = stored as Partial<FileFacts> & { error: unknown };
	if (s.error !== 'frontmatter' || !Array.isArray(s.tags) || !Array.isArray(s.links) || !Array.isArray(s.embeds)) return null;
	return { properties: {}, tags: s.tags, links: s.links, embeds: s.embeds, hasCode: s.hasCode === true };
}
