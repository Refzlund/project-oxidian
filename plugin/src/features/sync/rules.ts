import { compileRule, type CompiledRule } from '@oxidian/access'
import { matchesOrError } from '@oxidian/filters'
import { readFacts } from '@oxidian/metadata'
import type { FileFacts, Level, Person, RuleInput, StoredRule } from '@oxidian/protocol'

/** A sharing rule as the settings edit it: the filter is always text (a Bases expression, or a JSON group). */
export interface RuleDraft {
	id: string
	filter: string
	who: 'everyone' | string[]
	level: Level
	/** The server can't read it as it was saved: why, and the text it can't read. Gone once it's saved again. */
	unread?: { why: string; filter: string }
}

export const LEVELS: readonly { value: Level; label: string }[] = [
	{ value: 'hidden', label: 'Hidden' },
	{ value: 'read', label: 'Read only' },
	{ value: 'edit', label: 'Can edit' }
]

export const newDraft = (): RuleDraft => ({ id: '', filter: '', who: 'everyone', level: 'hidden' })

export function toDraft(rule: StoredRule): RuleDraft {
	const filter = typeof rule.filter === 'string' ? rule.filter : JSON.stringify(rule.filter)
	const draft: RuleDraft = { id: rule.id, filter, who: rule.who === 'everyone' ? 'everyone' : [...rule.who], level: rule.level }
	return rule.unread === undefined ? draft : { ...draft, unread: { why: rule.unread, filter } }
}

/** A filter written as `{ "and": [...] }` is a group; anything else is an expression. */
function filterValue(text: string): unknown {
	const t = text.trim()
	if (!t.startsWith('{')) return t
	try {
		return JSON.parse(t)
	} catch {
		return t
	}
}

export const toInput = (d: RuleDraft): RuleInput => ({ id: d.id, filter: filterValue(d.filter) as RuleInput['filter'], who: d.who, level: d.level })

function compile(d: RuleDraft, owner = 'me'): { ok: true; rule: CompiledRule } | { ok: false; error: string } {
	if (!d.filter.trim()) return { ok: false, error: 'Write a filter, for example file.inFolder("Private")' }
	if (d.who !== 'everyone' && d.who.length === 0) return { ok: false, error: 'Choose who it applies to' }
	return compileRule({ id: d.id, owner, filter: filterValue(d.filter), who: d.who, level: d.level })
}

/** Why a draft can't be saved, or null. The server checks the same way. */
export function checkRule(d: RuleDraft): string | null {
	const c = compile(d)
	return c.ok ? null : c.error
}

/**
 * @description What is wrong with a rule, for the line under it, or null. Of one the server can't read as it was saved it also
 *   says what comes of that, until it's saved again.
 * @param error - why it can't be saved (`checkRule`)
 */
export function ruleTrouble(d: RuleDraft, error: string | null, people: readonly Person[]): string | null {
	if (!d.unread) return error
	const why = error ?? (d.filter === d.unread.filter ? d.unread.why : null)
	const kept = d.who === 'everyone' ? 'everyone else' : describeWho(d.who, people)
	return why && `${why} Until you change or delete this rule and save, it counts as hiding all your files from ${kept}: no new ones reach them, and those they already have go when they move or their properties change. You still have them all.`
}

export interface NoteText {
	path: string
	text: string
}

function factsOf(note: NoteText): FileFacts | null {
	const r = readFacts(note.path, note.text)
	return r.ok ? r.value : null
}

/** Which notes a rule's filter matches, for the line under it ("matches 12 notes, e.g. …"). */
export function previewRule(d: RuleDraft, notes: readonly NoteText[], sample = 3): { count: number; sample: string[] } | { error: string } {
	const c = compile(d)
	if (!c.ok) return { error: c.error }
	const hits: string[] = []
	for (const note of notes) {
		const facts = factsOf(note)
		if (!facts) continue
		const m = matchesOrError(c.rule.ast, { path: note.path, facts })
		if (m.ok && m.value) hits.push(note.path)
	}
	return { count: hits.length, sample: hits.slice(0, sample) }
}

/** The server's invite preview, in a sentence. */
export function describeInvitePreview(p: { files: number; edit: number; read: number; hidden: number }): string {
	const n = (x: number) => x.toLocaleString('en-US')
	const sees = p.edit + p.read
	const parts = [`${n(p.edit)} to edit`]
	if (p.read) parts.push(`${n(p.read)} read only`)
	return `Someone you invite now would see ${n(sees)} of the vault's ${n(p.files)} shared files (${parts.join(', ')}); ${n(p.hidden)} would be hidden from them.`
}

export function describeWho(who: RuleDraft['who'], people: readonly Person[]): string {
	if (who === 'everyone') return 'Everyone'
	const names = who.map((id) => people.find((p) => p.personId === id)?.name ?? 'someone removed')
	return names.join(', ')
}

/** Toggles a person in a rule's `who`; turning everyone off starts from an empty list. */
export function toggleWho(who: RuleDraft['who'], personId: string | 'everyone'): RuleDraft['who'] {
	if (personId === 'everyone') return who === 'everyone' ? [] : 'everyone'
	const list = who === 'everyone' ? [] : who
	return list.includes(personId) ? list.filter((p) => p !== personId) : [...list, personId]
}
