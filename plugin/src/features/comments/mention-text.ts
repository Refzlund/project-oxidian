import { formatMention, parseMentions } from '@oxidian/comments/mentions'

/*
	The reply box shows a mention as `@Name` while it's typed; the stored text holds
	`@[Name](oxidian-person:<id>)` (Docs/Comments (design).md → The thread card). These convert between the two.
*/

/** A person picked from the `@` list while typing: their name as typed in, and their sync person id. */
export interface PickedMention {
	name: string
	id: string
}

/**
 * @description What the reply box shows for a stored text (editing a message): each mention as `@Name`, and the
 *   mentions it holds, so sending it again keeps them.
 */
export function toTyped(stored: string): { text: string; picked: PickedMention[] } {
	let text = ''
	let from = 0
	const picked: PickedMention[] = []
	for (const mention of parseMentions(stored)) {
		text += stored.slice(from, mention.from) + '@' + mention.name
		from = mention.to
		if (!picked.some((p) => p.id === mention.id)) picked.push({ name: mention.name, id: mention.id })
	}
	return { text: text + stored.slice(from), picked }
}

/**
 * @description The text to store for what was typed: every `@Name` of a person picked from the list becomes their
 *   mention. A picked name deleted from the text mentions nobody. Longer names go first, so `@Ann Lee` isn't
 *   taken for `@Ann`.
 */
export function toStored(typed: string, picked: readonly PickedMention[]): string {
	const names = [...picked].sort((a, b) => b.name.length - a.name.length)
	if (!names.length) return typed
	const escaped = names.map((p) => p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
	const pattern = new RegExp(`@(${escaped.join('|')})(?![\\p{L}\\p{N}_])`, 'gu')
	return typed.replace(pattern, (whole, name: string) => {
		const person = names.find((p) => p.name === name)
		return person ? formatMention(person.name, person.id) : whole
	})
}

/**
 * @description The `@` query being typed just before the caret (`@de` → `de`), or null when the caret isn't in one.
 *   An `@` only starts a mention at the start of the text or after a space, so an email address doesn't.
 * @param before - the text before the caret
 */
export function mentionQuery(before: string): string | null {
	const match = /(?:^|\s)@([^\s@]{0,40})$/u.exec(before)
	return match ? match[1] : null
}
