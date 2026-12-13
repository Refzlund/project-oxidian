import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import type { DrawingElement } from '../../drawings/model'
import type * as Marks from './hidden-marks.svelte'
import type * as Watch from './watch.svelte'

let runes: CompiledRunes
let marks: typeof Marks
let watching: typeof Watch
/**
 * Runs the effects due: the client runtime's flush, which the compiled modules' effects run on (bun resolves plain
 * `svelte` to its server build). Loaded by its path, as the runtime ships no types.
 */
let flush: () => void

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['hidden-marks', 'watch'])
	marks = await runes.load<typeof Marks>('hidden-marks')
	watching = await runes.load<typeof Watch>('watch')
	flush = ((await import(Bun.resolveSync('svelte/internal/client', import.meta.dir))) as { flush: () => void }).flush
})
afterAll(() => runes.remove())

const stroke = { id: 's', type: 'stroke' } as unknown as DrawingElement
const text = { id: 't', type: 'text' } as unknown as DrawingElement

describe('the marks a view hides', () => {
	test('a mark is hidden while some test hides it, and shown again once that test is removed', () => {
		const hidden = new marks.HiddenMarks()
		expect(hidden.hides(stroke)).toBe(false)
		const remove = hidden.add((mark) => mark.type === 'stroke')
		expect([hidden.hides(stroke), hidden.hides(text)]).toEqual([true, false])
		remove()
		remove()
		expect(hidden.hides(stroke)).toBe(false)
	})

	test('what reads it follows a test added or removed, as the editor’s drawing does (`DrawingHost.hides`)', () => {
		const hidden = new marks.HiddenMarks()
		const seen: boolean[] = []
		const stop = watching.watch(
			() => hidden.hides(stroke),
			(now) => seen.push(now)
		)
		flush()
		const remove = hidden.add(() => true)
		flush()
		remove()
		flush()
		stop()
		expect(seen).toEqual([false, true, false])
	})
})
