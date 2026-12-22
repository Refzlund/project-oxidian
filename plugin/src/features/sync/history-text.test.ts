import { expect, test } from 'bun:test'
import { describeNoteVersion, describeRestored, describeVersion } from './history-text'

const v = { version: 2, hash: 'h', size: 2048, mtime: 0, created: 1_000_000 - 120_000, replaced: Date.UTC(2026, 11, 1), current: false, chunks: [] }

test('a version line: when, size, and until when it is kept', () => {
	const d = describeVersion(v, 1_000_000, 30 * 86_400_000)
	expect(d.name).toBe('Version from 2 minutes ago')
	expect(d.desc).toStartWith('2.0 KB · kept until ')
	expect(describeVersion({ ...v, current: true, replaced: null }, 1_000_000, 0)).toEqual({ name: 'Current version (2 minutes ago)', desc: '2.0 KB' })
	expect(describeVersion({ ...v, created: 0 }, 1_000_000, 0).name).toBe('Version from before history was kept')
})

test('a note version says whose changes came after it, how big it is and until when it is kept', () => {
	const names = new Map([['p1', 'Basia']])
	const now = Date.UTC(2026, 0, 10)
	const d = describeNoteVersion({ created: now - 3_600_000, size: 2048, by: 'p1' }, names, now, 30 * 86_400_000)
	expect(d.name).toContain("before Basia's changes")
	expect(d.desc).toContain('kept until')
	expect(describeNoteVersion({ created: now, size: 1, by: null }, names, now, 0).name).toContain('before a restore')
	expect(describeNoteVersion({ created: now, size: 1, by: 'gone' }, names, now, 0).name).toContain("before someone's changes")
})

<<<<<<< HEAD
test("an agent's changes carry its name, or say it was an agent when its name isn't the reader's to know", () => {
	const names = new Map([['agent:a1', 'Claude']])
	const now = Date.UTC(2026, 0, 10)
	expect(describeNoteVersion({ created: now, size: 1, by: 'agent:a1' }, names, now, 0).name).toContain("before Claude's changes")
	expect(describeNoteVersion({ created: now, size: 1, by: 'agent:b2' }, names, now, 0).name).toContain("before an agent's changes")
=======
test('a restored version says where it is: in the file, or beside it when that was saved meanwhile', () => {
	expect(describeRestored('Pics/plan.png', 'Pics/plan.png', 1_000_000 - 120_000, 1_000_000)).toBe('plan.png is back to the version from 2 minutes ago.')
	expect(describeRestored('Pics/plan.png', 'Pics/plan 2.png', 1_000_000 - 120_000, 1_000_000)).toBe('plan.png changed while the version from 2 minutes ago was on its way, so that version is in Pics/plan 2.png.')
>>>>>>> agents/B
})
