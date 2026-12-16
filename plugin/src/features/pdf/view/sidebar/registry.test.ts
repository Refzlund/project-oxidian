import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../../../testing/rune-modules'
import type * as Registry from './registry.svelte'

let runes: CompiledRunes
let registry: typeof Registry

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['registry'])
	registry = await runes.load<typeof Registry>('registry')
})
afterAll(() => runes.remove())

describe('what moves pages dragged in the Pages tab', () => {
	test('none until organising registers one; taking it out leaves none, and an older one can’t take out a newer', () => {
		const sidebar = new registry.SidebarRegistry()
		expect(sidebar.pageMover).toBeNull()
		const first = { move: () => {} }
		const second = { move: () => {} }
		const removeFirst = sidebar.registerPageMover(first)
		expect(sidebar.pageMover).toBe(first)
		const removeSecond = sidebar.registerPageMover(second)
		removeFirst()
		expect(sidebar.pageMover).toBe(second)
		removeSecond()
		expect(sidebar.pageMover).toBeNull()
	})
})
