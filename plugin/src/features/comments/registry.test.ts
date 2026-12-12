import { afterAll, beforeAll, expect, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import type { CommentHost } from './host'
import type { CommentsRegistry as Registry } from './registry.svelte'

let runes: CompiledRunes
let CommentsRegistry: typeof Registry

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['registry'])
	CommentsRegistry = (await runes.load<{ CommentsRegistry: typeof Registry }>('registry')).CommentsRegistry
})
afterAll(() => runes.remove())

/** A leaf as the registry sees it. */
interface Leaf {
	sidebar: boolean
	mode: 'source' | 'preview' | null
}
const leaf = (mode: Leaf['mode'], sidebar = false): Leaf => ({ sidebar, mode })
const host = (kind: CommentHost['kind'], path = 'Note.md') => ({ kind, path }) as unknown as CommentHost

function setup() {
	return new CommentsRegistry<Leaf>({ inMainArea: (l) => !l.sidebar, mode: (l) => l.mode })
}

test('a Markdown leaf: its mode picks Live Preview or Reading view, and a switch is followed', () => {
	const registry = setup()
	const note = leaf('source')
	const [live, reading] = [host('note'), host('reading')]
	registry.register(note, live)
	registry.register(note, reading)
	registry.leafChanged(note)
	expect(registry.active).toBe(live)

	note.mode = 'preview'
	registry.layoutChanged()
	expect(registry.active).toBe(reading)
})

test('a sidebar leaf (the comments panel itself) never takes the file away', () => {
	const registry = setup()
	const drawing = leaf(null)
	const panel = leaf(null, true)
	const drawingHost = host('drawing', 'Drawing.md')
	registry.register(drawing, drawingHost)
	registry.leafChanged(drawing)
	registry.leafChanged(panel)
	expect(registry.active).toBe(drawingHost)
})

test('another main leaf without comments: nothing is active; a host registered later becomes active', () => {
	const registry = setup()
	const sheet = leaf(null)
	registry.register(sheet, host('sheet'))
	registry.leafChanged(sheet)
	const graph = leaf(null)
	registry.leafChanged(graph)
	expect(registry.active).toBeNull()

	const late = host('pdf', 'Doc.md')
	registry.register(graph, late)
	expect(registry.active).toBe(late)
})

test("removing the active leaf's host clears it; removing a replaced host changes nothing", () => {
	const registry = setup()
	const sheet = leaf(null)
	const first = host('sheet')
	const remove = registry.register(sheet, first)
	registry.leafChanged(sheet)
	const second = host('sheet')
	const removeSecond = registry.register(sheet, second)
	expect(registry.active).toBe(second)
	remove()
	expect(registry.active).toBe(second)
	removeSecond()
	expect(registry.active).toBeNull()
})

test('hostsOf lists the hosts showing a path, the followed leaf first', () => {
	const registry = setup()
	const [a, b, other] = [leaf('source'), leaf('source'), leaf('source')]
	const [hostA, hostB] = [host('note', 'Budget.md'), host('note', 'Budget.md')]
	registry.register(a, hostA)
	registry.register(b, hostB)
	registry.register(other, host('note', 'Other.md'))
	registry.leafChanged(b)
	expect(registry.hostsOf('Budget.md').map((found) => found.host)).toEqual([hostB, hostA])
	expect(registry.hostsOf('Missing.md')).toEqual([])
})

test('whenShown resolves once a host for the path registers, or empty after the timeout', async () => {
	const registry = setup()
	const waiting = registry.whenShown('Budget.md', 1000)
	const note = leaf('source')
	const budget = host('note', 'Budget.md')
	registry.register(note, budget)
	expect((await waiting).map((found) => found.host)).toEqual([budget])
	expect(await registry.whenShown('Missing.md', 5)).toEqual([])
})
