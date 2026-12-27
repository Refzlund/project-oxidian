import { describe, expect, test } from 'bun:test'
import { choiceText, demandText, deviceChoice, formatBytes, inheritedChoice, menuChoices, modeLabel, nextChoice, resultNotice, skipConfirm } from './device-choice'

const settings = [
	{ path: 'Archive', mode: 'skip' as const },
	{ path: 'Archive/Pinned', mode: 'keep' as const }
]

describe('deviceChoice', () => {
	test('the nearest setting wins and says where it comes from', () => {
		expect(deviceChoice('Archive/old.md', settings)).toEqual({ mode: 'skip', from: 'Archive' })
		expect(deviceChoice('archive/pinned/a.md', settings)).toEqual({ mode: 'keep', from: 'Archive/Pinned' })
		expect(deviceChoice('Notes/a.md', settings)).toEqual({ mode: 'keep', from: null })
		expect(deviceChoice('Archived/a.md', settings)).toEqual({ mode: 'keep', from: null })
	})
})

test('without a setting of its own, a path is as the folder around it', () => {
	const settings = [{ path: 'Photos', mode: 'skip' as const }, { path: 'Photos/Best', mode: 'keep' as const }]
	expect(inheritedChoice('photos/best', settings)).toEqual({ mode: 'skip', from: 'Photos' })
	expect(inheritedChoice('Photos/Best/a.jpg', settings)).toEqual({ mode: 'keep', from: 'Photos/Best' })
	expect(inheritedChoice('Photos', settings)).toEqual({ mode: 'keep', from: null })
})

describe('words', () => {
	test('menus offer the two other modes, and a row button the next one along', () => {
		const titles = (mode: 'keep' | 'demand' | 'skip') => menuChoices({ mode, from: null }).map((c) => c.title)
		expect(titles('keep')).toEqual(['On demand on this device', "Don't keep on this device"])
		expect(titles('demand')).toEqual(['Keep on this device', "Don't keep on this device"])
		expect(titles('skip')).toEqual(['Keep on this device', 'On demand on this device'])
		expect(nextChoice({ mode: 'keep', from: null }).mode).toBe('demand')
		expect(nextChoice({ mode: 'demand', from: null }).mode).toBe('skip')
		expect(nextChoice({ mode: 'skip', from: null }).mode).toBe('keep')
		expect(modeLabel('demand')).toBe('On demand')
	})

	test('on demand says when files go back, and what search finds', () => {
		expect(demandText(7)).toBe('Files here download when you open them, and go back to placeholders after 7 days unused. Search finds their names, folders and properties; their text only once downloaded.')
		expect(demandText(1)).toContain('after 1 day unused')
		expect(demandText(0)).toBe('Files here download when you open them. Search finds their names, folders and properties; their text only once downloaded.')
	})

	test('the details sentence names where the mode comes from', () => {
		expect(choiceText('Archive', { mode: 'skip', from: 'Archive' })).toBe('Not on this device: chosen here.')
		expect(choiceText('Archive/a.md', { mode: 'skip', from: 'Archive' })).toBe('Not on this device: follows Archive.')
		expect(choiceText('Notes', { mode: 'keep', from: null })).toBe('On this device (everything is, unless you choose otherwise).')
	})

	test('the confirm says how much goes and that it stays elsewhere; nothing here, no confirm', () => {
		expect(skipConfirm('Archive', { files: 31, bytes: 5 * 1024 * 1024, isCounted: true })).toBe(
			"This removes 31 files in Archive from this device (5.0 MB). They stay on the server and on your other devices, and changes not sent yet go up first. New files from elsewhere won't come here until you choose to keep it again."
		)
		expect(skipConfirm('Archive', { files: 0, bytes: 0, isCounted: true })).toBeNull()
	})

	test('as long as the files here may be more than are known, it asks in any case, and says why', () => {
		expect(skipConfirm('Archive', { files: 1, bytes: 900, isCounted: false })).toBe(
			"This removes at least 1 file in Archive from this device (900 B). Sync may not know of everything there yet, so it may be more. They stay on the server and on your other devices, and changes not sent yet go up first. New files from elsewhere won't come here until you choose to keep it again."
		)
		expect(skipConfirm('Archive', { files: 0, bytes: 0, isCounted: false })).toBe(
			"This removes what sync has of Archive from this device. Sync may not know of everything there yet, so it can't say how much that is. It stays on the server and on your other devices, and changes not sent yet go up first. New files from elsewhere won't come here until you choose to keep it again."
		)
	})

	test('the notice after a switch', () => {
		expect(resultNotice('Archive', { removed: ['a', 'b'], kept: [{ path: 'Archive/open.md', reason: 'open' }], downloaded: [] })).toBe(
			'Archive: removed 2 files from this device. 1 file open in an editor (Archive/open.md) leaves this device once closed.'
		)
		expect(resultNotice('Archive', { removed: ['a'], kept: [{ path: 'Archive/plan.png', reason: 'locked' }], downloaded: [] })).toBe(
			"Archive: removed 1 file from this device. 1 file (Archive/plan.png) can't be removed yet, maybe because another program has it open, and goes once that's possible."
		)
		expect(resultNotice('Archive', { removed: [], kept: [], downloaded: ['x'] })).toBe('Archive: downloaded 1 file.')
		expect(resultNotice('Notes', { removed: [], kept: [], downloaded: [] })).toBe('Notes: nothing to change on this device.')
	})

	test('sizes', () => {
		expect(formatBytes(900)).toBe('900 B')
		expect(formatBytes(1536)).toBe('1.5 KB')
		expect(formatBytes(250 * 1024 * 1024)).toBe('250 MB')
	})
})
