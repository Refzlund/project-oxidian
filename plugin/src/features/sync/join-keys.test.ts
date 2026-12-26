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
const HERE = { vault: 'vault-1', folder: 'Folder1234' }

test('the same code in the same folder is always asked for with the same keys, also after Obsidian ended; anything else with others', async () => {
	const { keys, again, database, names, open } = joinKeys()
	const first = await keys.for(CODE, HERE)
	expect(await keys.for(CODE, HERE)).toEqual(first)
	expect(await again().for(CODE, HERE)).toEqual(first)
	// (The last one is a copy of the folder, which has the folder's own id too.)
	const others = [await keys.for(CODE, { ...HERE, folder: 'Folder5678' }), await keys.for('another-code', HERE), await keys.for(CODE, { ...HERE, vault: 'vault-2' })]
	expect(new Set([first, ...others].map(({ publicKey }) => publicKey)).size).toBe(4)

	expect(await keys.triedWith(CODE, HERE)).toBe(first.publicKey)
	expect(await keys.triedWith(CODE, { ...HERE, folder: 'Folder9999' })).toBeNull()
	expect(await keys.triedWith(CODE, { ...HERE, vault: 'vault-3' })).toBeNull()
	// One database, closed each time; and the code itself isn't in it.
	expect([[...names], open()]).toEqual([['oxidian-joining'], 0])
	const kept = JSON.stringify([...database.data])
	expect([kept.includes(CODE), kept.includes(await seedCodeHash(CODE))]).toEqual([false, true])
})

test('where it isn’t known which vault this is, each try has keys of its own, and none are kept', async () => {
	const { keys, database } = joinKeys()
	const tries = [await keys.for(CODE, null), await keys.for(CODE, null)]
	expect(tries[0].publicKey).not.toBe(tries[1].publicKey)
	expect([await keys.triedWith(CODE, null), database.data.size, await keys.unsettledFor(tries[0])]).toEqual([null, 0, 0])
})

test('they are written down before they are given out: a code is never used with keys that may be lost', async () => {
	const { database } = joinKeys()
	database.set = async () => Promise.reject(new Error('no space'))
	await expect(new JoinKeys(() => database).for(CODE, HERE)).rejects.toThrow('no space')
})

test('a pairing made with them is unsettled for ten minutes after the last try; then they can be forgotten, and others stay', async () => {
	const { keys, database } = joinKeys()
	const [mine, others] = [await keys.for(CODE, HERE), await keys.for('another-code', HERE)]
	expect(await keys.unsettledFor(mine)).toBeWithin(9.9 * 60_000, 10 * 60_000 + 1)
	// (Any of the tries may be the one that the server took. And a clock that was set back doesn't make it any longer.)
	const aged = async (by: number) => {
		for (const [key, value] of [...database.data] as [string, { at: number }][]) await database.set(key, { ...value, at: value.at - by })
	}
	await aged(4 * 60_000)
	expect(await keys.unsettledFor(mine)).toBeWithin(5.9 * 60_000, 6 * 60_000 + 1)
	await keys.for(CODE, HERE)
	expect(await keys.unsettledFor(mine)).toBeWithin(9.9 * 60_000, 10 * 60_000 + 1)
	await aged(-60 * 60_000)
	expect(await keys.unsettledFor(mine)).toBe(10 * 60_000)
	await aged(120 * 60_000)
	expect(await keys.unsettledFor(mine)).toBe(0)

	await keys.forget(mine)
	expect(await keys.triedWith(CODE, HERE)).toBeNull()
	expect(await keys.triedWith('another-code', HERE)).toBe(others.publicKey)
	// A pairing that wasn't made here has nothing to wait for.
	expect(await keys.unsettledFor(mine)).toBe(0)
})
