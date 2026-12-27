import { describe, expect, spyOn, test } from 'bun:test'
import { SyncError, toBase64 } from '@oxidian/protocol'
import { REMOTE, type LiveNote } from '@oxidian/sync-client'
import * as Y from 'yjs'
import { FileProperties, OwnProperties, sameAtServer } from './own-properties'

/*
	Whether the server has a note's properties as this device has them (`OwnProperties`): a note of one Yjs document here,
	another as the server's, and a clock moved by hand. And the same of notes that aren't bound, going by their files (`FileProperties`).
*/

const head = (more = '') => `---\ntitle: Pens\n${more}---\n`

function bound(text = head() + 'words') {
	const doc = new Y.Doc()
	const server = new Y.Doc()
	doc.getText('content').insert(0, text)
	const send = () => Y.applyUpdate(server, Y.encodeStateAsUpdate(doc))
	send()
	const state = { now: 0, asked: 0, text: null as string | null, out: null as SyncError | null, layout: () => {} }
	const note = { segments: () => [doc.getText('content')], keys: () => ['a'], ready: () => true, onLayout: (fn: () => void) => (state.layout = fn) }
	const ask = async (_: string, sv: string) => {
		state.asked++
		if (state.out) throw state.out
		return { update: toBase64(Y.encodeStateAsUpdate(server, Uint8Array.from(atob(sv), (c) => c.charCodeAt(0)))), sv: toBase64(Y.encodeStateVector(server)) }
	}
	const inNote = () => doc.getText('content').toString()
	const properties = new OwnProperties(note as unknown as LiveNote, () => state.text ?? inNote(), ask, () => state.now)
	/** Whether it waits once the server's answer, if it was asked, is here; `later`: that many ms on. */
	const waits = async (later = 0) => {
		state.now += later
		properties.waits()
		await Bun.sleep(0)
		return properties.waits()
	}
	/** Puts `line` among the properties, or takes it out. */
	const add = (line: string, origin: unknown = 'here') => doc.transact(() => doc.getText('content').insert(4, line), origin)
	const remove = (length: number) => doc.transact(() => doc.getText('content').delete(4, length), 'here')
	return { doc, server, send, state, properties, waits, add, remove }
}

describe('whether the server has the properties', () => {
	test('a note just bound is asked about once, and not again while nothing changes', async () => {
		const { state, properties, waits } = bound()
		expect(properties.waits()).toBe(true)
		expect(await waits()).toBe(false)
		expect(await waits(60_000)).toBe(false)
		expect(state.asked).toBe(1)
	})

	test('a property added or taken out here waits until the server has it (mutant: going by the state vector alone)', async () => {
		const { send, waits, add, remove } = bound()
		await waits()
		for (const change of [() => add('tag: a\n'), () => remove('tag: a\n'.length)]) {
			change()
			expect(await waits()).toBe(true)
			expect(await waits(1000)).toBe(true)
			send()
			expect(await waits(3000)).toBe(false)
		}
	})

	test('one changed again while the server was asked waits for the later one', async () => {
		const { doc, server, state, properties, waits, add, send } = bound()
		await waits()
		add('tag: a\n')
		send()
		state.now += 1000
		properties.waits()
		add('tag: b\n')
		await Bun.sleep(0)
		expect(await waits(1000)).toBe(true)
		Y.applyUpdate(server, Y.encodeStateAsUpdate(doc))
		expect(await waits(3000)).toBe(false)
	})

	test('somebody else’s change of the properties waits for nothing, nor does a change of the rest', async () => {
		const { doc, state, waits, add } = bound()
		await waits()
		add('tag: a\n', REMOTE)
		expect(await waits()).toBe(false)
		doc.getText('content').insert(doc.getText('content').length, ' and more')
		expect(await waits(1000)).toBe(false)
		expect(state.asked).toBe(1)
	})

	test('properties the view has and the note’s document hasn’t yet: waits, and the server isn’t asked for them', async () => {
		const { state, waits } = bound()
		await waits()
		state.text = head('tag: a\n') + 'words'
		expect(await waits(1000)).toBe(true)
		expect(state.asked).toBe(1)
		state.text = null
		expect(await waits()).toBe(false)
	})

	test('out of reach, it goes on waiting and asks ever more seldom; other documents are asked about anew', async () => {
		const { state, properties, waits } = bound()
		state.out = new SyncError('network')
		for (let i = 0; i < 100; i++) expect(await waits(100)).toBe(true)
		expect(state.asked).toBeLessThan(12)
		state.out = null
		expect(await waits(3000)).toBe(false)
		state.layout()
		expect(properties.waits()).toBe(true)
		expect(await waits(3000)).toBe(false)
	})

	test('while the server can’t be asked, or the note’s documents are being replaced, it goes on waiting', async () => {
		const doc = new Y.Doc()
		doc.getText('content').insert(0, head())
		const state = { isReady: true, asked: 0 }
		const note = { segments: () => [doc.getText('content')], keys: () => ['a'], ready: () => state.isReady, onLayout: () => {} }
		const answer = () => ({ update: toBase64(Y.encodeStateAsUpdate(doc)), sv: toBase64(Y.encodeStateVector(doc)) })
		let isThere = false
		const properties = new OwnProperties(note as unknown as LiveNote, head, () => (state.asked++, isThere ? Promise.resolve(answer()) : null), () => 0)
		expect(properties.waits()).toBe(true)
		await Bun.sleep(0)
		expect(properties.waits()).toBe(true)
		isThere = true
		properties.waits()
		await Bun.sleep(0)
		expect(properties.waits()).toBe(false)
		state.isReady = false
		expect(properties.waits()).toBe(true)
	})

	test('a fault as it asks is told, and it goes on waiting', async () => {
		const { state, waits } = bound()
		const told = spyOn(console, 'error').mockImplementation(() => {})
		state.out = new TypeError('broken') as unknown as SyncError
		expect(await waits()).toBe(true)
		expect(told).toHaveBeenCalledTimes(1)
		told.mockRestore()
	})
})

describe('whether the server has the properties of notes that aren’t bound', () => {
	/** Some notes' files, those of them that the server has as they are, and a clock moved by hand. */
	function files(...paths: string[]) {
		const state = { now: 0, asked: [] as string[][], there: new Set(paths), out: null as Error | null }
		const notes = paths.map((path) => ({ path, text: head() + 'words' }))
		const ask = async (which: string[]) => {
			state.asked.push(which)
			if (state.out) throw state.out
			return which.filter((path) => state.there.has(path))
		}
		const properties = new FileProperties(ask, () => state.now)
		const waits = async (later = 0) => {
			state.now += later
			properties.waits(notes)
			await Bun.sleep(0)
			return properties.waits(notes)
		}
		/** One is written here, which the server doesn't have yet. */
		const write = (i: number, text: string) => {
			notes[i].text = text
			state.there.delete(notes[i].path)
		}
		return { state, notes, properties, waits, write }
	}

	test('asked about once, all in one question, and not again while their properties stay as they are', async () => {
		const { state, notes, properties, waits, write } = files('a', 'b')
		expect(properties.waits(notes)).toBe(true)
		expect(await waits()).toBe(false)
		write(1, head() + 'other words')
		expect(await waits(60_000)).toBe(false)
		expect(state.asked).toEqual([['a', 'b']])
	})

	test('a property that changed waits until the server has the file, and only that file is asked about; taken back, too', async () => {
		const { state, waits, write } = files('a', 'b')
		await waits()
		for (const text of [head('tag: a\n'), head()]) {
			write(1, text)
			state.asked = []
			expect(await waits()).toBe(true)
			expect(await waits(1000)).toBe(true)
			state.there.add('b')
			expect(await waits(3000)).toBe(false)
			expect(new Set(state.asked.flat())).toEqual(new Set(['b']))
		}
	})

	test('while the server has it not, it is asked ever more seldom; another change is asked about soon', async () => {
		const { state, waits, write } = files('a')
		write(0, head('tag: a\n'))
		for (let i = 0; i < 100; i++) expect(await waits(100)).toBe(true)
		expect(state.asked.length).toBeLessThan(12)
		write(0, head('tag: b\n'))
		state.there.add('a')
		expect(await waits()).toBe(true)
		expect(await waits(100)).toBe(false)
	})

	test('changed and changed back while the server was asked: asked about once more', async () => {
		const { state, notes, properties, waits, write } = files('a')
		await waits()
		write(0, head('tag: a\n'))
		properties.waits(notes)
		state.now += 1000
		state.there.add('a')
		properties.waits(notes)
		write(0, head())
		expect(await waits()).toBe(true)
		state.there.add('a')
		expect(await waits(1000)).toBe(false)
	})

	test('one that the server goes by already is asked about only once its properties change', async () => {
		const { state, notes, properties, waits, write } = files('a')
		properties.settle(notes[0])
		expect(await waits()).toBe(false)
		expect(state.asked).toEqual([])
		write(0, head('tag: a\n'))
		expect(await waits()).toBe(true)
	})

	test('while the server can’t be asked, and after a fault, which is told, it goes on waiting', async () => {
		const { state, notes, waits } = files('a')
		expect(new FileProperties(() => null, () => 0).waits(notes)).toBe(true)
		const told = spyOn(console, 'error').mockImplementation(() => {})
		state.out = new TypeError('broken')
		expect(await waits()).toBe(true)
		expect(told).toHaveBeenCalledTimes(1)
		told.mockRestore()
		state.out = null
		expect(await waits(1000)).toBe(false)
	})

	test('the server has a file only by its own word that it holds the same', async () => {
		const found = new Map<string, unknown>([
			['same', { state: 'synced', hash: '' }],
			['same text', { state: 'refused', reason: 'not-exact' }],
			['on its way', { state: 'waiting' }],
			['kept here', { state: 'refused', reason: 'not-synced' }],
			['offline', { state: 'unknown', reason: 'offline' }]
		])
		const engine = { atServer: async () => found } as unknown as Parameters<typeof sameAtServer>[0]
		expect(await sameAtServer(engine, [...found.keys(), 'not answered'])).toEqual(['same', 'same text'])
	})
})
