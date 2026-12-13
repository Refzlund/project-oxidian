import { expect, test } from 'bun:test'
import type { Person } from '@oxidian/protocol'
import { followSync, peopleOf, type PeopleSource } from './follow-sync'

/*
	The hooks comments take from sync (`follow-sync.ts`), as `index.ts` wires them: the people list says
	"not yet" (null) before sync's engine exists, never "nobody" ([]), and every sync and settings change
	reaches the comments.
*/

const arthur: Person = { personId: 'p-arthur', name: 'Arthur', admin: true, removed: false }

test('before sync has an engine, the people list is "not yet" (null), never an empty list (mutant: `: []`)', async () => {
	expect(await peopleOf({ engine: null })).toBeNull()
	expect(await peopleOf(null)).toBeNull()
	expect(await peopleOf(undefined)).toBeNull()
})

test('with an engine, the people list is what the server gives; a server that can\'t be reached rejects', async () => {
	const sync: PeopleSource = { engine: { api: { people: async () => ({ people: [arthur] }) } } }
	expect(await peopleOf(sync)).toEqual([arthur])
	const offline: PeopleSource = { engine: { api: { people: () => Promise.reject(new Error('offline')) } } }
	await expect(peopleOf(offline)).rejects.toThrow('offline')
})

/** A plugin whose settings and sync can be changed, and whose teardowns can be run. */
function standIn(withSync = true) {
	const settingsListeners = new Set<() => void>()
	const syncListeners = new Set<() => void>()
	const teardowns: (() => void)[] = []
	const plugin = {
		settings: { onChange: (fn: () => void) => (settingsListeners.add(fn), () => void settingsListeners.delete(fn)) },
		sync: withSync ? { onChange: (fn: () => void) => (syncListeners.add(fn), () => void syncListeners.delete(fn)) } : null,
		register: (fn: () => void) => void teardowns.push(fn)
	}
	return {
		plugin,
		syncChange: () => syncListeners.forEach((fn) => fn()),
		settingsChange: () => settingsListeners.forEach((fn) => fn()),
		unload: () => teardowns.forEach((fn) => fn())
	}
}

test('a sync change (it started, connected) and a settings change (name, colour) each reach the comments, until unload', () => {
	const { plugin, syncChange, settingsChange, unload } = standIn()
	const heard: string[] = []
	let now = ''
	followSync(plugin, () => heard.push(now))

	now = 'sync'
	syncChange()
	now = 'settings'
	settingsChange()
	expect(heard).toEqual(['sync', 'settings'])

	unload()
	syncChange()
	settingsChange()
	expect(heard).toEqual(['sync', 'settings'])
})

test('without sync, settings changes still reach the comments', () => {
	const { plugin, settingsChange } = standIn(false)
	let heard = 0
	followSync(plugin, () => heard++)
	settingsChange()
	expect(heard).toBe(1)
})

test('the comments feature takes its people list and its sync and settings changes from these hooks', async () => {
	const index = await Bun.file(new URL('./index.ts', import.meta.url)).text()
	expect(index).toContain('people: () => peopleOf(plugin.sync)')
	expect(index).toContain('followSync(plugin, ctx.syncChanged)')
})
