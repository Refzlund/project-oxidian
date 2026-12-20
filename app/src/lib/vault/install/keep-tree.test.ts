import { expect, test } from 'bun:test'
import type { KeepEntry } from '../../native/contract'
import { visibleRows } from './keep-tree'
import { keepSummary } from './install-text'

const entry = (path: string, folder: boolean): KeepEntry => ({ path, name: path.split('/').at(-1) ?? path, folder, files: 1, size: 1, mode: 'keep', own: false })

test('the rows are the top level, with each open folder’s own level under it', () => {
	const levels = {
		'': [entry('Archive', true), entry('Notes', true), entry('Inbox.md', false)],
		Notes: [entry('Notes/Deep', true), entry('Notes/a.md', false)],
		'Notes/Deep': [entry('Notes/Deep/b.md', false)]
	}
	const closed = visibleRows(levels, new Set())
	expect(closed.map((r) => r.entry.path)).toEqual(['Archive', 'Notes', 'Inbox.md'])
	const open = visibleRows(levels, new Set(['Notes', 'Notes/Deep']))
	expect(open.map((r) => [r.entry.path, r.depth])).toEqual([
		['Archive', 0],
		['Notes', 0],
		['Notes/Deep', 1],
		['Notes/Deep/b.md', 2],
		['Notes/a.md', 1],
		['Inbox.md', 0]
	])
	// Open but not loaded yet: nothing under it until its level arrives.
	expect(visibleRows(levels, new Set(['Archive'])).map((r) => r.entry.path)).toEqual(['Archive', 'Notes', 'Inbox.md'])
})

test('the confirm screen says Everything, or what the choice leaves out', () => {
	expect(keepSummary([])).toBe('Everything')
	expect(keepSummary([{ path: 'Archive', mode: 'skip' }, { path: 'Library', mode: 'demand' }, { path: 'Archive/Keep', mode: 'keep' }])).toBe('Everything, but 1 not kept, 1 on demand, 1 kept inside those')
})
