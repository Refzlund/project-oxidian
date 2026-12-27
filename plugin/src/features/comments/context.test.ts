import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { Person } from '@oxidian/protocol'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import { colorFromId } from '../../shared/person-color'
import type { SyncIdentity } from './authors'
import type { CommentsContext as Context, CommentsPorts } from './context.svelte'

/*
	Who the user is and the people list, as the comments UI sees them while sync comes up: comments mount
	before sync's engine starts, so the UI must show the user's own colour at once, offer them in the `@`
	list, and pick the people list up once sync connects, rather than keeping an empty answer as fresh.
*/

let runes: CompiledRunes
let CommentsContext: typeof Context
/** Svelte's client runtime, the one the compiled modules use: to watch a value as a component would. */
let svelte: { effect_root(fn: () => void): () => void; render_effect(fn: () => void): void; flush(): void }

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['store', 'context'])
	CommentsContext = (await runes.load<{ CommentsContext: typeof Context }>('context')).CommentsContext
	svelte = await import(Bun.resolveSync('svelte/internal/client', import.meta.dir))
})
afterAll(() => runes.remove())

const person = (personId: string, name: string, extra: Partial<Person> = {}): Person => ({ personId, name, admin: false, removed: false, ...extra })
const PURPLE = '#7c3aed'

/** Sync as the comments see it: no engine until `connect`, then a server answering with `people`. */
function syncStandIn(options: { joined?: boolean; people?: Person[]; stored?: Record<string, unknown> } = {}) {
	let engine = false
	let identity: SyncIdentity | null = options.joined === false ? null : { personId: 'p-arthur', name: 'Arthur' }
	const stored = new Map<string, unknown>(Object.entries(options.stored ?? {}))
	let asked = 0
	const ports: CommentsPorts = {
		settings: () => ({ enabled: true, side: 'right', highlight: true, showResolved: false }) as never,
		identity: () => identity,
		local: () => ({ displayName: 'Arthur', color: PURPLE }),
		people: async () => {
			asked++
			return engine ? (options.people ?? []) : null
		},
		builds: null,
		render: () => () => {},
		confirm: async () => true,
		storage: { load: (key) => stored.get(key), save: (key, value) => stored.set(key, value) },
		phone: false
	}
	return {
		ports,
		stored,
		asked: () => asked,
		connect: () => (engine = true),
		join: (id: SyncIdentity) => (identity = id)
	}
}

/** Every value `read` gave, re-read as a component would whenever what it read changes. */
function watch<T>(read: () => T): { values: T[]; stop: () => void } {
	const values: T[] = []
	const stop = svelte.effect_root(() => svelte.render_effect(() => void values.push(read())))
	svelte.flush()
	return { values, stop }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

test("before sync connects, the user's own comments already show their colour setting (not the id's colour)", () => {
	const ctx = new CommentsContext(syncStandIn().ports)
	expect(ctx.look('p-arthur', 'Arthur').color).toBe(PURPLE)
	expect(colorFromId('p-arthur')).not.toBe(PURPLE)
})

test("the user's colour setting wins over the server's copy of it (which follows a moment later)", () => {
	const sync = syncStandIn({ stored: { 'oxidian-comments-people': { personId: 'p-arthur', people: [person('p-arthur', 'Arthur', { color: '#00ff00' })] } } })
	expect(new CommentsContext(sync.ports).look('p-arthur', 'Arthur').color).toBe(PURPLE)
})

test("an answer from 'no engine yet' isn't kept as a loaded list: connecting loads it, and the UI follows", async () => {
	const sync = syncStandIn({ people: [person('p-arthur', 'Arthur R'), person('p-basia', 'Basia', { color: '#ff0000' })] })
	const ctx = new CommentsContext(sync.ports)

	// A pane attaches before sync has started.
	await ctx.refreshPeople()
	expect(ctx.people).toEqual([])
	const look = watch(() => ctx.look('p-basia', 'Basia').color)
	expect(look.values).toEqual([colorFromId('p-basia')])

	// Sync connects (its status changes): the list is asked for again, at once, not after the 5 minutes a
	// loaded list is kept.
	sync.connect()
	ctx.syncChanged()
	await settle()
	svelte.flush()
	expect(ctx.people.map((p) => p.personId)).toEqual(['p-arthur', 'p-basia'])
	expect(look.values.at(-1)).toBe('#ff0000')
	look.stop()

	// Further sync changes don't ask again while the list is fresh.
	const asked = sync.asked()
	ctx.syncChanged()
	await settle()
	expect(sync.asked()).toBe(asked)
})

test('the list the server last gave is kept on this device, and used at the next start before sync connects', async () => {
	const sync = syncStandIn({ people: [person('p-arthur', 'Arthur'), person('p-basia', 'Basia')] })
	const first = new CommentsContext(sync.ports)
	sync.connect()
	await first.refreshPeople()

	const restarted = syncStandIn({ stored: Object.fromEntries(sync.stored) })
	expect(new CommentsContext(restarted.ports).people.map((p) => p.personId)).toEqual(['p-arthur', 'p-basia'])
	// Another pairing's list isn't used.
	const other = syncStandIn({ stored: Object.fromEntries(sync.stored) })
	other.join({ personId: 'p-someone-else', name: 'Cy' })
	expect(new CommentsContext(other.ports).people).toEqual([])
})

test('the user can mention themself: offered by their own name, even before the list loads', async () => {
	const sync = syncStandIn({ people: [person('p-arthur', 'Arthur'), person('p-basia', 'Basia'), person('p-gone', 'Arthurina', { removed: true })] })
	const ctx = new CommentsContext(sync.ports)
	expect(ctx.canMention).toBe(true)
	expect(ctx.mentionable('Arth').map((p) => p.personId)).toEqual(['p-arthur'])

	sync.connect()
	await ctx.refreshPeople()
	// Once listed, once only; a removed person isn't offered.
	expect(ctx.mentionable('arth').map((p) => p.personId)).toEqual(['p-arthur'])
	expect(ctx.mentionable('').map((p) => p.personId)).toEqual(['p-arthur', 'p-basia'])
})

test('without sync nobody can be mentioned, and the user joining a vault later is followed', () => {
	const sync = syncStandIn({ joined: false })
	const ctx = new CommentsContext(sync.ports)
	expect(ctx.canMention).toBe(false)
	expect(ctx.mentionable('')).toEqual([])

	const me = watch(() => ctx.me().by)
	sync.join({ personId: 'p-arthur', name: 'Arthur' })
	ctx.syncChanged()
	svelte.flush()
	expect(me.values).toEqual(['local', 'p-arthur'])
	expect(ctx.canMention).toBe(true)
	me.stop()
})
