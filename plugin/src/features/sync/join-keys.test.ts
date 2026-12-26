import { expect, test } from 'bun:test'
import { MemoryStore } from '@oxidian/sync-client'
import { seedCodeHash } from '@oxidian/protocol'
import { JoinKeys } from './join-keys'

/** Keys over one database, which outlives each time it is opened, and how often that was. */
function joinKeys() {
	const database = Object.assign(new MemoryStore(), { close: async () => void open-- })
	let open = 0
	const names = new Set<string>()
	const make = () => new JoinKeys((name) => (names.add(name), open++, database))
	return { keys: make(), again: make, database, names, open: () => open }
}
const CODE = 'AbCd1234-_efGH'

test('the same code in the same folder is always asked for with the same keys, also after Obsidian ended; anything else with others', async () => {
	const { keys, again, database, names, open } = joinKeys()
	const first = await keys.for(CODE, 'Folder1234')
	expect(await keys.for(CODE, 'Folder1234')).toEqual(first)
	expect(await again().for(CODE, 'Folder1234')).toEqual(first)
	const others = [await keys.for(CODE, 'Folder5678'), await keys.for('another-code', 'Folder1234')]
	expect(new Set([first, ...others].map(({ publicKey }) => publicKey)).size).toBe(3)

	expect(await keys.triedWith(CODE, 'Folder1234')).toBe(first.publicKey)
	expect(await keys.triedWith(CODE, 'Folder9999')).toBeNull()
	// One database, closed each time; and the code itself isn't in it.
	expect([[...names], open()]).toEqual([['oxidian-joining'], 0])
	const kept = JSON.stringify([...database.data])
	expect([kept.includes(CODE), kept.includes(await seedCodeHash(CODE))]).toEqual([false, true])
})

test('they are written down before they are given out: a code is never used with keys that may be lost', async () => {
	const { database } = joinKeys()
	database.set = async () => Promise.reject(new Error('no space'))
	await expect(new JoinKeys(() => database).for(CODE, 'Folder1234')).rejects.toThrow('no space')
})

test('a pairing made with them is unsettled for ten minutes after the first try; then they can be forgotten, and others stay', async () => {
	const { keys, database } = joinKeys()
	const [mine, others] = [await keys.for(CODE, 'Folder1234'), await keys.for('another-code', 'Folder1234')]
	expect(await keys.unsettledFor(mine)).toBeWithin(9.9 * 60_000, 10 * 60_000 + 1)
	// (Asked with again: still from the first time. And a clock that was set back doesn't make it any longer.)
	const aged = async (by: number) => {
		for (const [key, value] of [...database.data] as [string, { at: number }][]) await database.set(key, { ...value, at: value.at - by })
	}
	await aged(4 * 60_000)
	await keys.for(CODE, 'Folder1234')
	expect(await keys.unsettledFor(mine)).toBeWithin(5.9 * 60_000, 6 * 60_000 + 1)
	await aged(-60 * 60_000)
	expect(await keys.unsettledFor(mine)).toBe(10 * 60_000)
	await aged(120 * 60_000)
	expect(await keys.unsettledFor(mine)).toBe(0)

	await keys.forget(mine)
	expect(await keys.triedWith(CODE, 'Folder1234')).toBeNull()
	expect(await keys.triedWith('another-code', 'Folder1234')).toBe(others.publicKey)
	// A pairing that wasn't made here has nothing to wait for.
	expect(await keys.unsettledFor(mine)).toBe(0)
})
