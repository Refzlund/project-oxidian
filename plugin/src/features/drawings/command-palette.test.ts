import { describe, expect, test } from 'bun:test'
import { fuzzyScore, rankCommands, stepHighlight, type DrawingCommand } from './command-palette'

/** A command whose id is its title in lower case. */
const command = (title: string, extra: Partial<DrawingCommand> = {}): DrawingCommand => ({ id: title.toLowerCase(), title, ...extra })
const titles = (list: readonly DrawingCommand[]) => list.map((c) => c.title)

describe('with nothing typed', () => {
	const commands = [
		command('Zoom', { relevant: true }),
		command('Delete'),
		command('Copy'),
		command('Align', { relevant: true }),
		command('Bold'),
		command('Arrange')
	]

	test('what applies to the selection, then what was used lately (most recent first), then the rest A–Z', () => {
		expect(titles(rankCommands(commands, '', ['bold', 'copy', 'gone']))).toEqual(['Align', 'Zoom', 'Bold', 'Copy', 'Arrange', 'Delete'])
	})

	test('among the relevant, one used lately comes first', () => {
		expect(titles(rankCommands(commands, '  ', ['zoom']))).toEqual(['Zoom', 'Align', 'Arrange', 'Bold', 'Copy', 'Delete'])
	})
})

describe('fuzzy matching', () => {
	test('every typed letter in order, case and typed spaces aside', () => {
		expect(fuzzyScore('Align left', 'AL LE')).not.toBeNull()
		expect(fuzzyScore('Align', 'la')).toBeNull()
		expect(fuzzyScore('Group', 'gx')).toBeNull()
		expect(fuzzyScore('Group', '')).toBe(0)
	})

	test('letters in a run and at word starts score higher', () => {
		const alignLeft = fuzzyScore('Align left', 'al')!
		const duplicateAll = fuzzyScore('Duplicate all', 'al')!
		expect(alignLeft).toBeGreaterThan(duplicateAll)
		// A camel-case word start counts as one.
		expect(fuzzyScore('sendToBack', 'tb')!).toBeGreaterThan(fuzzyScore('sentbook', 'tb')!)
	})

	test('the best placement counts, not the first found', () => {
		// "line" as the word: 5 for each letter (a word start, then three running on) = 20. Jumping to the "e"
		// starting "ends" scores 19 (a gap), and the first letters found ("Al-i-g-n" and on) lower still.
		expect(fuzzyScore('Align line ends', 'line')).toBe(20)
	})

	test('ranked best first, non-matches dropped', () => {
		const commands = [command('Bring forward'), command('Group'), command('Delete')]
		expect(titles(rankCommands(commands, 'gr', []))).toEqual(['Group', 'Bring forward'])
	})

	test('equal scores: the relevant one, then the one used lately, then A–Z', () => {
		const commands = [command('Load'), command('Lock'), command('Look', { relevant: true }), command('Loft')]
		// (All four score alike for "lo": A–Z alone would give Load, Lock, Loft, Look.)
		expect(titles(rankCommands(commands, 'lo', ['lock']))).toEqual(['Look', 'Lock', 'Load', 'Loft'])
	})
})

describe('moving the highlight', () => {
	const list = [command('A'), command('B', { disabled: true }), command('C')]

	test('passes over disabled commands and wraps round the ends', () => {
		expect(stepHighlight(list, 0, 1)).toBe(2)
		expect(stepHighlight(list, 2, 1)).toBe(0)
		expect(stepHighlight(list, 0, -1)).toBe(2)
		expect(stepHighlight(list, 2, -1)).toBe(0)
	})

	test('from none: down starts at the top, up at the bottom', () => {
		expect(stepHighlight(list, -1, 1)).toBe(0)
		expect(stepHighlight(list, -1, -1)).toBe(2)
	})

	test('none when nothing can run', () => {
		expect(stepHighlight([command('X', { disabled: true })], -1, 1)).toBe(-1)
		expect(stepHighlight([], -1, 1)).toBe(-1)
	})
})
