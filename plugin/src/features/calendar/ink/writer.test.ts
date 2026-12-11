import { describe, expect, mock, test } from 'bun:test'
import type { Day } from '@oxidian/calendar'
import { newInkNote, parseInkDay, type InkDay } from '@oxidian/drawing/ink-day'
import { emptyDrawing, type StrokeElement } from '@oxidian/drawing/model'
import { fakeVault, obsidianStandIns } from '../editor/fake-vault'
import type { DayChange, LoadedDay } from './plan'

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
// The writing screen's component: the save path under test never mounts it, and Bun cannot load a `.svelte` file.
mock.module('./InkWriter.svelte', () => ({ default: {} }))
// A notice fragment: enough of Obsidian's DOM helpers for the history's `record`.
;(globalThis as Record<string, unknown>).createFragment = () => {
	const fragment = { text: '', createSpan: ({ text }: { text: string }) => (fragment.text += text), createEl: () => ({ addEventListener() {} }) }
	return fragment
}

const { recordSave, saveDay } = await import('./writer')
const { calendarHistory } = await import('../editor/history')

/** A short stroke at a point of a day, as the writer makes them. */
function stroke(id: string, x: number, y: number): StrokeElement {
	return { id, type: 'stroke', x, y, w: 10, h: 10, points: [[0, 0, 0.5], [10, 10, 0.5]], size: 1.5, stroke: 'default' }
}

/** A day's handwriting holding these strokes. */
const inkOf = (date: Day, strokes: StrokeElement[]): InkDay => parseInkDay(newInkNote(date, { day: [100, 100], strokes, drawing: emptyDrawing() }))

/** A day's note as the writer read it when the month opened. */
function loaded(date: Day, text: string): LoadedDay {
	return { date, path: `Ink/${date}.md`, text, ink: parseInkDay(text) }
}

describe('saving handwriting goes into the calendar history', () => {
	test('Ctrl+Z takes the whole save back (a day written, one made, one emptied), and Ctrl+Y does it again', async () => {
		const vault = fakeVault()
		vault.addFolder('Ink')
		const written = newInkNote('2026-12-16', inkOf('2026-12-16', [stroke('a', 10, 10)]))
		const emptied = newInkNote('2026-12-18', inkOf('2026-12-18', []))
		vault.add('Ink/2026-12-16.md', null, written)
		vault.add('Ink/2026-12-18.md', null, emptied)
		const changes: DayChange[] = [
			{ kind: 'write', date: '2026-12-16', loaded: loaded('2026-12-16', written), ink: inkOf('2026-12-16', [stroke('a', 10, 10), stroke('b', 40, 40)]) },
			{ kind: 'create', date: '2026-12-17', ink: inkOf('2026-12-17', [stroke('c', 5, 5)]), text: newInkNote('2026-12-17', inkOf('2026-12-17', [stroke('c', 5, 5)])) },
			{ kind: 'delete', date: '2026-12-18', loaded: loaded('2026-12-18', emptied) }
		]

		const saved = []
		for (const change of changes) saved.push((await saveDay(vault.app, 'Ink', change))!)
		const afterSave = ['16', '17', '18'].map((d) => vault.text(`Ink/2026-12-${d}.md`))
		// The premise: the save wrote each kind of change.
		expect(afterSave[0]).not.toBe(written)
		expect(afterSave.map((text) => text !== null)).toEqual([true, true, false])

		recordSave(vault.app, saved)
		expect(shown.at(-1)).toBe('Saved writing on 3 days. ')
		await calendarHistory.undo()
		expect(['16', '17', '18'].map((d) => vault.text(`Ink/2026-12-${d}.md`))).toEqual([written, null, emptied])
		await calendarHistory.redo()
		expect(['16', '17', '18'].map((d) => vault.text(`Ink/2026-12-${d}.md`))).toEqual(afterSave)
	})

	test('a day that turned out full is written nowhere and noted for no undo; a save that wrote nothing records nothing', async () => {
		const vault = fakeVault()
		vault.addFolder('Ink')
		const day = '2026-12-16'
		const text = newInkNote(day, inkOf(day, []))
		vault.add(`Ink/${day}.md`, null, text)
		const huge = inkOf(day, Array.from({ length: 6000 }, (_, i) => stroke(`s${i}`, i % 90, i % 90)))
		expect(await saveDay(vault.app, 'Ink', { kind: 'write', date: day, loaded: loaded(day, text), ink: huge })).toBeNull()
		expect(vault.text(`Ink/${day}.md`)).toBe(text)
		const count = shown.length
		recordSave(vault.app, [])
		expect(shown.length).toBe(count)
	})
})
