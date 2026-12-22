import { expect, mock, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { handClock } from '../../../testing/hand-clock'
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
const { placeOf, registerKeptText, settleFor, sweepAfter } = await import('./kept-text-files')

/** A vault whose events are sent by hand, and what recognised text was told of them. */
function setup() {
	const events = new Map<string, (...args: unknown[]) => void>()
	const local = new Map<string, unknown>()
	const told: unknown[][] = []
	const state = { bytes: 'new', placeholder: false }
	/** The PDFs text is kept for, and the files in the vault. */
	const held: string[] = []
	const files = new Map<string, TFile>()
	const clock = handClock()
	/** A PDF was read, to be hashed: something is told of it, once it has been. */
	let hashing = false
	const paired = { device: null as object | null, started: true }
	let ready = () => {}
	let unload = () => {}
	const app = {
		loadLocalStorage: (key: string) => local.get(key) ?? null,
		saveLocalStorage: (key: string, value: unknown) => void local.set(key, value),
		vault: { on: (name: string, fn: (...args: unknown[]) => void) => void events.set(name, fn), readBinary: async () => ((hashing = true), new TextEncoder().encode(state.bytes).buffer), getFileByPath: (path: string) => files.get(path) ?? null },
		workspace: { onLayoutReady: (fn: () => void) => void (ready = fn) }
	}
	const engine = { placeholderOf: () => (state.placeholder ? {} : null) }
	const sync = {
		get device() {
			return paired.device
		},
		get engine() {
			return paired.started ? engine : null
		}
	}
	const plugin = { app, registerEvent: () => {}, register: (work: () => void) => void (unload = work), sync }
	const kept = {
		places: async (at: string) => held.map((path) => placeOf(app, path)).filter((place) => place === at || place.startsWith(at.endsWith('|') ? at : `${at}/`)),
		left: async (place: string, sha256: string | null = null) => void told.push(['left', place, sha256]),
		moved: async (from: string, to: string) => void told.push(['moved', from, to])
	}
	registerKeptText(plugin as never, kept, clock.later)
	/** Time goes by, and what comes of it is done. */
	const pass = async (ms: number) => {
		hashing = false
		clock.advance(ms)
		await Bun.sleep(2)
		while (hashing && !told.length) await Bun.sleep(2)
		return [...told]
	}
	/** Sends an event; what was told once the files were looked at, unless something else is done first. */
	const send = async (name: string, ...args: unknown[]) => {
		told.length = 0
		events.get(name)!(...args)
		// (Not at once: sync has yet to put a file in place.)
		await Bun.sleep(1)
		if (name === 'delete') expect(told).toEqual([])
		return pass(settleFor)
	}
	/** Puts a PDF in the vault, with text kept for it. */
	const add = (path: string) => {
		const file = new TFile(path)
		held.push(path)
		files.set(path, file)
		return file
	}
	return { app, state, paired, files, add, send, pass, events, ready: () => ready(), unload: () => unload(), place: (path: string) => placeOf(app, path) }
}

test('a place names the vault too, the same each time, another vault’s another', () => {
	const one = setup()
	expect(one.place('A.pdf')).toBe(one.place('A.pdf'))
	expect(one.place('A.pdf')).not.toBe(setup().place('A.pdf'))
})

test('a PDF, or a folder, deleted or renamed is told; another kind of file isn’t', async () => {
	const { send, place, add, files } = setup()
	const scan = add('Scans/A.pdf')
	add('Scans/B.pdf')
	add('C.pdf')
	files.delete('Scans/A.pdf')
	expect(await send('delete', scan)).toEqual([['left', place('Scans/A.pdf'), null]])
	files.delete('Scans/B.pdf')
	expect(await send('delete', { path: 'Scans' })).toEqual([['left', place('Scans/A.pdf'), null], ['left', place('Scans/B.pdf'), null]])
	expect(await send('rename', new TFile('B.PDF'), 'A.PDF')).toEqual([['moved', place('A.PDF'), place('B.PDF')]])
	expect(await send('delete', new TFile('Note.md'))).toEqual([])
})

test('sync putting a placeholder in a PDF’s place, and the PDF again, is a delete with the file back at once: its text stays', async () => {
	const { send, place, add, files, state } = setup()
	const file = add('Scan.pdf')
	/** Sync's way of writing a file (`ObsidianVaultFs.replace`): the old one is removed, the new one renamed there. */
	const written = () => {
		files.delete('Scan.pdf')
		const sent = send('delete', file)
		files.set('Scan.pdf', new TFile('Scan.pdf'))
		return sent
	}
	state.placeholder = true
	state.bytes = ''
	expect(await written()).toEqual([])
	// Downloaded again: the same bytes, whose text stays, are told; other bytes let the old text go.
	state.placeholder = false
	state.bytes = 'the scan'
	expect(await written()).toEqual([['left', place('Scan.pdf'), createHash('sha256').update('the scan').digest('hex')]])
	// A placeholder deleted for good takes the text with it.
	state.placeholder = true
	files.delete('Scan.pdf')
	expect(await send('delete', file)).toEqual([['left', place('Scan.pdf'), null]])
})

test('PDFs deleted while Obsidian was closed lose their text some time after it started, once the vault’s files are loaded', async () => {
	const { ready, pass, place, add, files } = setup()
	add('Here.pdf')
	add('Gone.pdf')
	files.clear()
	expect(await pass(sweepAfter * 2)).toEqual([])
	files.set('Here.pdf', new TFile('Here.pdf'))
	ready()
	expect(await pass(sweepAfter)).toEqual([])
	expect(await pass(settleFor)).toEqual([['left', place('Gone.pdf'), null]])
})

test('that never takes the text of a PDF sync holds a placeholder of, or may, nor of one being put in place just then', async () => {
	const held = setup()
	held.add('Scan.pdf')
	held.files.clear()
	held.state.placeholder = true
	held.ready()
	await held.pass(sweepAfter)
	expect(await held.pass(settleFor)).toEqual([])

	const waiting = setup()
	waiting.add('Scan.pdf')
	waiting.files.clear()
	Object.assign(waiting.paired, { device: {}, started: false })
	waiting.ready()
	await waiting.pass(sweepAfter)
	expect(await waiting.pass(settleFor)).toEqual([])

	const writing = setup()
	const file = writing.add('Scan.pdf')
	writing.files.clear()
	writing.ready()
	await writing.pass(sweepAfter)
	writing.files.set('Scan.pdf', file)
	expect(await writing.pass(settleFor)).toEqual([])
})

test('nothing is looked at once the plugin is gone', async () => {
	const { events, unload, ready, pass, add, files } = setup()
	const file = add('A.pdf')
	files.clear()
	events.get('delete')!(file)
	unload()
	ready()
	await pass(sweepAfter)
	expect(await pass(settleFor)).toEqual([])
})

test('a PDF saved over is hashed and told, only when text is kept for it, and never for sync’s placeholder', async () => {
	const { send, place, state, add } = setup()
	add('Saved over.pdf')
	const sha256 = createHash('sha256').update('new').digest('hex')
	expect(await send('modify', new TFile('Saved over.pdf'))).toEqual([['left', place('Saved over.pdf'), sha256]])
	state.placeholder = true
	expect(await send('modify', new TFile('Saved over.pdf'))).toEqual([])
	state.placeholder = false
	expect(await send('modify', new TFile('Never read.pdf'))).toEqual([])
})
