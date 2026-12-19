export type { ParseError, Result, ParserState } from './state';
export { START } from './state';
export type { FactsReader } from './reader';
export { createFactsReader, readFacts } from './reader';

const TRUE_STRINGS = new Set(['true', 'yes', '1']);

/** True if a `private` property (any case) is set to true, "true", "yes", 1 or "1". */
export function isPrivate(properties: Record<string, unknown>): boolean {
	for (const [k, v] of Object.entries(properties)) {
		if (k.toLowerCase() !== 'private') continue;
		if (v === true || v === 1) return true;
		if (typeof v === 'string' && TRUE_STRINGS.has(v.trim().toLowerCase())) return true;
	}
	return false;
}
export { frontmatterBlock } from './head';
export type { StoredFacts, ViewFacts } from './stored';
export { FACTS_READER, stamp, storedFacts, viewFacts } from './stored';
export type { YamlRead } from './frontmatter';
export { jsonWithin, readYaml } from './frontmatter';
