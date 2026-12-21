import { expect, mock, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { obsidianStandIns } from '../../../testing/obsidian-stand-ins'

/** Obsidian's file, as `instanceof` tells it from a folder. */
class TFile {
	stat = { size: 1, mtime: 1 }
	constructor(
		public path: string,
		public extension = path.split('.').at(-1)!
	) {}
}
mock.module('obsidian', () => ({ ...obsidianStandIns, TFile }))
const { placeOf, registerKeptText } = await import('./kept-text-files')

/** A vault whose events are sent by hand, and what recognised text was told of them. */
function setup() {
	const events = new Map<string, (...args: unknown[]) => void>()
	const local = new Map<string, unknown>()
	const told: unknown[][] = []
	const state = { bytes: 'new', placeholder: false, held: true }
	const app = {
		loadLocalStorage: (key: string) => local.get(key) ?? null,
		saveLocalStorage: (key: string, value: unknown) => void local.set(key, value),
		vault: { on: (name: string, fn: (...args: unknown[]) => void) => void events.set(name, fn), readBinary: async () => new TextEncoder().encode(state.bytes).buffer }
	}
	const plugin = { app, registerEvent: () => {}, sync: { engine: { placeholderOf: () => (state.placeholder ? {} : null) } } }
	const kept = {
		holds: async (place: string) => (told.push(['holds', place]), state.held),
		left: async (place: string, sha256: string | null = null) => void told.push(['left', place, sha256]),
		moved: async (from: string, to: string) => void told.push(['moved', from, to])
	}
	registerKeptText(plugin as never, kept)
	const send = async (name: string, ...args: unknown[]) => {
		told.length = 0
		events.get(name)!(...args)
		await Bun.sleep(5)
		return told.filter(([what]) => what !== 'holds')
	}
	return { app, state, send, place: (path: string) => placeOf(app, path) }
}

test('a place names the vault too, the same each time, another vault’s another', () => {
	const one = setup()
	expect(one.place('A.pdf')).toBe(one.place('A.pdf'))
	expect(one.place('A.pdf')).not.toBe(setup().place('A.pdf'))
})

test('a PDF, or a folder, deleted or renamed is told; another kind of file isn’t', async () => {
	const { send, place } = setup()
	expect(await send('delete', new TFile('Scans/A.pdf'))).toEqual([['left', place('Scans/A.pdf'), null]])
	expect(await send('delete', { path: 'Scans' })).toEqual([['left', place('Scans'), null]])
	expect(await send('rename', new TFile('B.PDF'), 'A.PDF')).toEqual([['moved', place('A.PDF'), place('B.PDF')]])
	expect(await send('delete', new TFile('Note.md'))).toEqual([])
})

test('a PDF saved over is hashed and told, only when text is kept for it, and never for sync’s placeholder', async () => {
	const { send, place, state } = setup()
	const sha256 = createHash('sha256').update('new').digest('hex')
	expect(await send('modify', new TFile('Saved over.pdf'))).toEqual([['left', place('Saved over.pdf'), sha256]])
	state.placeholder = true
	expect(await send('modify', new TFile('Saved over.pdf'))).toEqual([])
	state.placeholder = false
	state.held = false
	expect(await send('modify', new TFile('Saved over.pdf'))).toEqual([])
})
