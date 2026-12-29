import { isPrivate } from '@oxidian/metadata';
import { matchesOrError, parseFilter, type FilterAst } from '@oxidian/filters';
import { LEVEL_ORDER, stricter, type FileFacts, type Level, type PersonId, type Scope } from '@oxidian/protocol';
import { FAILS, NO, unreadSays, YES, type Answers, type TextFacts } from './unread';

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
 * its block says that it's Private all the same (`@oxidian/metadata` ParseError), and beside it what is known of its text: `inText`, where
 * Obsidian keeps nothing of the note, and what stands beside it is empty for that.
 */
export interface AccessFile {
	path: string;
	owner: PersonId;
	scope: Scope;
	facts: FileFacts | ({ error: string; saysPrivate?: true; inText?: TextFacts } & TextFacts);
}

export const loosest = (levels: Level[]): Level =>
	levels.reduce<Level>((a, b) => (LEVEL_ORDER[a] >= LEVEL_ORDER[b] ? a : b), 'hidden');

/** Whether going from `before` to `after` lets someone see or do more. */
export const loosens = (before: Level, after: Level): boolean => LEVEL_ORDER[after] > LEVEL_ORDER[before];

/** What a rule says of a file; of one whose properties couldn't be read, all that it may say. */
function ruleSays({ ast }: CompiledRule, { path, facts }: Pick<AccessFile, 'path' | 'facts'>): Answers {
	if ('error' in facts) return unreadSays(ast, path, facts.inText ?? facts);
	const match = matchesOrError(ast, { path, facts }, {});
	return !match.ok ? FAILS : match.value ? YES : NO;
}

/** Whether a rule goes for a file: it matches, or it can't be worked out, which hides the file. Null: only properties that couldn't be read could tell. */
export function ruleMatches(rule: CompiledRule, file: Pick<AccessFile, 'path' | 'facts'>): boolean | null {
	const { yes, no, fails } = ruleSays(rule, file);
	return no && (yes || fails) ? null : !no;
}

/** What a rule leaves people of a file: its level, all of it, or nothing when it can't be worked out. Null as for `ruleMatches`. */
function leftBy(rule: CompiledRule, file: AccessFile): Level | null {
	const { yes, no, fails } = ruleSays(rule, file);
	if (fails) return no || (yes && rule.level !== 'hidden') ? null : 'hidden';
	if (yes) return no && rule.level !== 'edit' ? null : rule.level;
	return 'edit';
}

/**
 * What a rule does that only the properties could answer, while they can't be read:
 * - `hides`: it hides the note, as the rules or the note's place are new to it;
 * - `keeps`: the note stays as it was, so that it doesn't come and go for others as its properties are typed. With a block that is too large to
 *   read, closed or (in a long note) still open, tags and links aren't known either, so a rule that asks for those keeps it as well. But it
 *   hides a note with a link or a tag that is too long;
 * - `says-nothing`: for what the note and the other rules say.
 */
export type Unanswered = 'hides' | 'keeps' | 'says-nothing';

/**
 * What `person` may do with a file, from the file's own facts and its owner's rules:
 * - personal files belong to their person; the owner always edits their own file;
 * - `Private: true` (any case; true, "yes", 1) hides it from everyone else, also when it stands in a block that
 *   couldn't be read;
 * - otherwise the strictest matching rule of the owner's, and with none, editable. A rule that can't be
 *   evaluated counts as hiding the file;
 * - with facts that couldn't be read it's never looser than `previous`, and a file never seen before is hidden (failing closed). For a
 *   rule that only the properties could answer, see `Unanswered`.
 *   → NOTE: with `keeps`, the note stays as it was until its properties can be read, a rule is saved or the note is moved.
 */
export function accessFor(person: PersonId, file: AccessFile, rules: readonly CompiledRule[], previous: Level | null, unanswered: Unanswered = 'keeps'): Level {
	if (file.scope === 'person') return file.owner === person ? 'edit' : 'hidden';
	if (file.owner === person) return 'edit';
	const { facts } = file;
	const isUnread = 'error' in facts;
	if (isUnread ? facts.saysPrivate : isPrivate(facts.properties)) return 'hidden';
	const hides = unanswered === 'hides' || (unanswered === 'keeps' && isUnread && facts.error === 'unknown');
	let level: Level = isUnread ? (previous ?? 'hidden') : 'edit';
	for (const rule of rules) {
		if (rule.owner !== file.owner) continue;
		if (rule.who !== 'everyone' && !rule.who.includes(person)) continue;
		level = stricter(level, leftBy(rule, file) ?? (hides ? 'hidden' : 'edit'));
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
