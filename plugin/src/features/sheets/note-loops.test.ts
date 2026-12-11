import { describe, expect, test } from 'bun:test'
import { NoteLoops } from './note-loops'

/** A cell of a pretend note: a number, or another note's cell plus a number. */
type PretendCell = number | { note: string; cell: string; plus?: number; times?: number }

/** A pretend workbook: each cell's value, or `'loop'` when it read through a loop that couldn't be followed. */
type PretendWorkbook = Record<string, number | 'loop'>

/**
 * Notes whose cells read each other, read through a `NoteLoops` with a cache, as `SheetCells` does.
 * Counts every workbook built.
 */
function pretendVault(notes: Record<string, Record<string, PretendCell>>, failing = new Set<string>()) {
	const loops = new NoteLoops<PretendWorkbook>()
	const kept = new Map<string, PretendWorkbook>()
	let builds = 0
	const read = (path: string): PretendWorkbook | null => {
		const cached = kept.get(path)
		if (cached) return cached
		return loops.workbook(path, () => build(path), (workbook) => kept.set(path, workbook))
	}
	const build = (path: string): PretendWorkbook => {
		builds++
		if (failing.has(path)) throw new Error(`cannot build ${path}`)
		const out: PretendWorkbook = {}
		for (const [cell, content] of Object.entries(notes[path])) {
			if (typeof content === 'number') {
				out[cell] = content
				continue
			}
			const other = read(content.note)?.[content.cell] ?? 'loop'
			out[cell] = other === 'loop' ? 'loop' : other * (content.times ?? 1) + (content.plus ?? 0)
		}
		return out
	}
	return {
		value: (path: string, cell: string) => read(path)?.[cell] ?? 'loop',
		get builds() {
			return builds
		},
		kept,
		forget: () => kept.clear()
	}
}

describe('notes that read each other', () => {
	const pingPong = {
		Ping: { A1: 1, B1: { note: 'Pong', cell: 'A1', plus: 1 } },
		Pong: { A1: { note: 'Ping', cell: 'A1', times: 10 } }
	}

	test('a loop between notes that is no loop between cells gets the right values, whichever is asked first', () => {
		const pingFirst = pretendVault(pingPong)
		expect(pingFirst.value('Ping', 'B1')).toBe(11)
		expect(pingFirst.value('Pong', 'A1')).toBe(10)
		const pongFirst = pretendVault(pingPong)
		expect(pongFirst.value('Pong', 'A1')).toBe(10)
		expect(pongFirst.value('Ping', 'B1')).toBe(11)
	})

	test('nothing built during one read is reused by the next', () => {
		const notes = structuredClone(pingPong)
		const vault = pretendVault(notes)
		expect(vault.value('Ping', 'B1')).toBe(11)
		notes.Ping.A1 = 2
		vault.forget()
		expect(vault.value('Ping', 'B1')).toBe(21)
	})

	test('a real loop between cells shows the loop', () => {
		const vault = pretendVault({ Ping: { A1: { note: 'Pong', cell: 'A1' } }, Pong: { A1: { note: 'Ping', cell: 'A1' } } })
		expect(vault.value('Ping', 'A1')).toBe('loop')
		expect(vault.value('Pong', 'A1')).toBe('loop')
	})

	test('the outermost workbook is kept; one built inside it that met the loop is not', () => {
		const vault = pretendVault(pingPong)
		vault.value('Ping', 'B1')
		expect([...vault.kept.keys()]).toEqual(['Ping'])
	})

	test('a note that read a workbook which met the loop is not kept either', () => {
		const vault = pretendVault({
			Ping: { A1: 1, B1: { note: 'Pong', cell: 'A1' }, C1: { note: 'Other', cell: 'A1' } },
			Pong: { A1: { note: 'Ping', cell: 'A1', times: 10 } },
			Other: { A1: { note: 'Pong', cell: 'A1', plus: 5 } }
		})
		expect(vault.value('Ping', 'C1')).toBe(15)
		expect([...vault.kept.keys()]).toEqual(['Ping'])
	})

	test('each note is built once per read, however many cells name it', () => {
		const many = (note: string, count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`B${i + 1}`, { note, cell: 'A1', plus: i }]))
		const vault = pretendVault({ Ping: { A1: 1, ...many('Pong', 30) }, Pong: { A1: 2, ...many('Ping', 30) } })
		expect(vault.value('Ping', 'B30')).toBe(31)
		// Ping, Pong, and one stand-in for Ping.
		expect(vault.builds).toBe(3)
		vault.forget()
		expect(vault.value('Pong', 'B30')).toBe(30)
		expect(vault.builds).toBe(6)
	})

	test('a build that throws deep inside another leaves nothing half done for the next read', () => {
		const vault = pretendVault(
			{ ...pingPong, Outer: { A1: { note: 'Ping', cell: 'B1' }, B1: { note: 'Broken', cell: 'A1' } }, Broken: { A1: 1 } },
			new Set(['Broken'])
		)
		expect(() => vault.value('Outer', 'A1')).toThrow('cannot build Broken')
		vault.forget()
		// Pong is the outermost build again (nothing is left marked as being built), so it is kept.
		expect(vault.value('Pong', 'A1')).toBe(10)
		expect([...vault.kept.keys()]).toEqual(['Pong'])
	})
})
