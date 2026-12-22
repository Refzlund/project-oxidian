import type { FileVersion } from '@oxidian/sync-client'
import { formatAgo, formatBytes } from './status-text'

/**
 * @description Who made a change, as a history says it: a person by name, one of the reader's agents by its name, any
 *   other agent as "an agent" (its name is its person's business), and anyone else as "someone".
 * @param by - a person id, or `agent:<id>`
 * @param names - by the same ids
 */
export const editorName = (by: string, names: ReadonlyMap<string, string>): string => names.get(by) ?? (by.startsWith('agent:') ? 'an agent' : 'someone')

/** One kept text of a note: when, by whom the change after it was made, how big, and until when it's kept. */
export function describeNoteVersion(
	v: { created: number; size: number; by: string | null },
	names: ReadonlyMap<string, string>,
	now: number,
	keepMs: number
): { name: string; desc: string } {
	const by = v.by ? editorName(v.by, names) : null
	const after = by ? `, before ${by}'s changes` : ', before a restore'
	return {
		name: `Version from ${formatAgo(v.created, now)}${after}`,
		desc: `${formatBytes(v.size)} · kept until ${new Date(v.created + keepMs).toLocaleDateString()}`
	}
}

/** One version's line in the history: when, how big, and how long it's still kept. */
export function describeVersion(v: FileVersion, now: number, keepMs: number): { name: string; desc: string } {
	const when = v.created ? formatAgo(v.created, now) : 'before history was kept'
	const name = v.current ? `Current version (${when})` : `Version from ${when}`
	const kept = v.replaced ? ` · kept until ${new Date(v.replaced + keepMs).toLocaleDateString()}` : ''
	return { name, desc: `${formatBytes(v.size)}${kept}` }
}
