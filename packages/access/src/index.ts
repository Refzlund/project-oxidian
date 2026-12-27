import { isPrivate } from '@oxidian/metadata';
import { matchesOrError, parseFilter, type FilterAst } from '@oxidian/filters';
import { LEVEL_ORDER, stricter, type FileFacts, type Level, type PersonId, type Scope } from '@oxidian/protocol';

export { isPrivate };
export { agentFolderLevel, agentMayWrite, agentReaches, agentSees, type AgentReach, type AgentScope } from './agent';

/**
 * One of an owner's sharing rules: files matching `filter` get `level` for the people in `who`. Among the rules
 * that match, the strictest wins; a file no rule matches is shared and editable.
 */
export interface Rule {
	id: string;
	owner: PersonId;
	/** A Bases filter: an expression string or an and/or/not group. Only the file's own facts. */
	filter: unknown;
	who: 'everyone' | PersonId[];
	level: Level;
}

export interface CompiledRule extends Rule {
	ast: FilterAst;
}

/** A rule made ready to be asked of files, or why it can't be, in words; `tooLarge`: its filter is more than is read, whatever is in it. */
export function compileRule(rule: Rule): { ok: true; rule: CompiledRule } | { ok: false; error: string; tooLarge?: true } {
	if (!(rule.level in LEVEL_ORDER)) return { ok: false, error: 'unknown level' };
	const parsed = parseFilter(rule.filter, 'rule');
	if (!parsed.ok) return { ok: false, ...parsed.error };
	return { ok: true, rule: { ...rule, ast: parsed.value } };
}

/**
 * What `access` needs to know about a file. `facts` is an error when the file couldn't be read, with `saysPrivate` when something in
 * its block says that it's Private all the same (`@oxidian/metadata` ParseError).
 */
export interface AccessFile {
	path: string;
	owner: PersonId;
	scope: Scope;
	facts: FileFacts | { error: string; saysPrivate?: true };
}

export const loosest = (levels: Level[]): Level =>
	levels.reduce<Level>((a, b) => (LEVEL_ORDER[a] >= LEVEL_ORDER[b] ? a : b), 'hidden');

/** Whether going from `before` to `after` lets someone see or do more. */
export const loosens = (before: Level, after: Level): boolean => LEVEL_ORDER[after] > LEVEL_ORDER[before];

/**
 * What `person` may do with a file, from the file's own facts and its owner's rules:
 * - personal files belong to their person; the owner always edits their own file;
 * - facts that couldn't be read keep `previous`, and a file never seen before is hidden (failing closed);
 * - `Private: true` (any case; true, "yes", 1) hides it from everyone else, also when it stands in a block that
 *   couldn't be read;
 * - otherwise the strictest matching rule of the owner's, and with none, editable. A rule that can't be
 *   evaluated counts as hiding the file.
 */
export function accessFor(person: PersonId, file: AccessFile, rules: readonly CompiledRule[], previous: Level | null): Level {
	if (file.scope === 'person') return file.owner === person ? 'edit' : 'hidden';
	if (file.owner === person) return 'edit';
	if ('error' in file.facts) return file.facts.saysPrivate ? 'hidden' : (previous ?? 'hidden');
	if (isPrivate(file.facts.properties)) return 'hidden';
	let level: Level = 'edit';
	for (const rule of rules) {
		if (rule.owner !== file.owner) continue;
		if (rule.who !== 'everyone' && !rule.who.includes(person)) continue;
		const match = matchesOrError(rule.ast, { path: file.path, facts: file.facts }, {});
		if (!match.ok) return 'hidden';
		if (match.value) level = stricter(level, rule.level);
	}
	return level;
}

/**
 * An attachment (an image, a PDF) is no more visible than the notes of its own owner that embed it:
 * - embedded: the stricter of its own rules and the loosest of those notes (a picture in a private note stays
 *   private, the same picture also in a shared note is shared);
 * - `embedders` null (never embedded yet): its own rules;
 * - embedded before but no longer (orphaned): it keeps what it had, never looser.
 */
export function attachmentAccess(
	person: PersonId,
	file: AccessFile,
	rules: readonly CompiledRule[],
	embedders: Level[] | null,
	previous: Level | null
): Level {
	const own = accessFor(person, file, rules, previous);
	if (file.owner === person || embedders === null) return own;
	if (embedders.length === 0) return stricter(own, previous ?? 'hidden');
	return stricter(own, loosest(embedders));
}
