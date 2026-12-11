import { describe, expect, mock, test } from 'bun:test'
import { fakeVault, obsidianStandIns } from '../editor/fake-vault'
import { planNote } from './plan'

/** Notices shown, by text. */
const shown: string[] = []

mock.module('obsidian', () => ({
	...obsidianStandIns,
	Modal: class {},
	Notice: class {
		constructor(message: unknown) {
			shown.push(typeof message === 'string' ? message : String((message as { text?: string }).text ?? ''))
		}
		hide() {}
	}
}))
// A notice fragment: enough of Obsidian's DOM helpers for the history's `record`.
;(globalThis as Record<string, unknown>).createFragment = () => {
	const fragment = { text: '', createSpan: ({ text }: { text: string }) => (fragment.text += text), createEl: () => ({ addEventListener() {} }) }
	return fragment
}

const { convertNotes, setUpCalendarBase } = await import('./index')
const { calendarHistory } = await import('../editor/history')

describe('Set up calendar base: its undo', () => {
	const path = 'Calendar/Calendar.base'

	test('an option changed since in the Bases toolbar refuses the undo, and the base is kept as it is', async () => {
		const vault = fakeVault()
		vault.addFolder('Calendar')
		vault.add(path, null, '{"views":[{"type":"table","name":"Table"}]}')
		await setUpCalendarBase(vault.app)
		const setUp = vault.text(path)!
		expect(setUp).not.toContain('"name":"Table"}]}')
		vault.files.get(path)!.body = setUp.replace('"name":"Table"', '"name":"Table","limit":5')
		const toolbar = vault.text(path)
		await calendarHistory.undo()
		expect(shown.at(-1)).toStartWith(`Could not undo Set up ${path}: `)
		expect(shown.at(-1)).toEndWith(': Calendar.base changed since, so it was left as it is.')
		expect(vault.text(path)).toBe(toolbar)
	})

	test('unchanged, undo writes back what was there, and redo the setup again', async () => {
		const vault = fakeVault()
		vault.addFolder('Calendar')
		const before = '{"views":[{"type":"table","name":"Table"}]}'
		vault.add(path, null, before)
		await setUpCalendarBase(vault.app)
		const setUp = vault.text(path)
		await calendarHistory.undo()
		expect(vault.text(path)).toBe(before)
		await calendarHistory.redo()
		expect(vault.text(path)).toBe(setUp)
	})

	test('a base the setup made goes to the trash on undo', async () => {
		const vault = fakeVault()
		await setUpCalendarBase(vault.app)
		expect(vault.text(path)).not.toBeNull()
		await calendarHistory.undo()
		expect([vault.text(path), vault.trash]).toEqual([null, [path]])
	})
})

describe('Convert calendar properties: its undo', () => {
	/** Two Calendar Bases notes in `Calendar/`, and what converting them renames. */
	function notes() {
		const vault = fakeVault()
		vault.addFolder('Calendar')
		const items = [
			{ path: 'Calendar/Gym.md', frontmatter: { 'Start Date': '2026-12-15T18:00', Repeat: 'Every week', 'End Date': '2026-12-15T19:00' } },
			{ path: 'Calendar/Dentist.md', frontmatter: { 'Start Date': '2027-02-03T14:30' } }
		].map(({ path, frontmatter }) => ({ file: vault.add(path, frontmatter) as never, plan: planNote(path, frontmatter)! }))
		return { vault, items }
	}

	test('undo renames every note back, each property in its place', async () => {
		const { vault, items } = notes()
		await convertNotes(vault.app, items)
		expect(Object.keys(vault.files.get('Calendar/Gym.md')!.frontmatter!)).toEqual(['Start', 'Repeat', 'End'])
		await calendarHistory.undo()
		expect(Object.keys(vault.files.get('Calendar/Gym.md')!.frontmatter!)).toEqual(['Start Date', 'Repeat', 'End Date'])
		expect(vault.files.get('Calendar/Dentist.md')!.frontmatter).toEqual({ 'Start Date': '2027-02-03T14:30' })
	})

	test('a note converted elsewhere since the list was made is not counted', async () => {
		const { vault, items } = notes()
		// The phone converted Dentist while the list was open.
		vault.files.get('Calendar/Dentist.md')!.frontmatter = { Start: '2027-02-03T14:30' }
		await convertNotes(vault.app, items)
		expect(shown.at(-1)).toBe('Converted 1 note. ')
	})

	test('a converted property changed since (the phone moved Dentist) refuses the whole undo: no note is renamed back', async () => {
		const { vault, items } = notes()
		await convertNotes(vault.app, items)
		vault.files.get('Calendar/Dentist.md')!.frontmatter!.Start = '2027-02-04T09:00'
		await calendarHistory.undo()
		expect(shown.at(-1)).toBe('Could not undo Converted 2 notes: Dentist changed since, so it was left as it is.')
		expect(Object.keys(vault.files.get('Calendar/Gym.md')!.frontmatter!)).toEqual(['Start', 'Repeat', 'End'])
	})
})
