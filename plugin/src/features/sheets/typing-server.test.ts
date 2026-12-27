import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import type { SocketLike } from '@oxidian/sync-client'
import { online, until, World, type TestDevice } from '../../../../server/tests/harness'
import { loadSheetCode, openSheetView, type SheetCode } from '../../testing/sheet-devices'
import { ViewBindings } from '../sync/view-binding'
import { parseCell } from './address'
import { spreadsheetWith } from './engine/workbook-fixture'
import { sheetBlock } from './format'
import { draftTimeoutMs, realPresenceClock, type PlaybackClock } from '../../shared/live-presence'
import type { SheetPresence } from './peers.svelte'
import type { SheetView } from './view'

/*
	Someone typing in a cell, seen by another person as they type, through the REAL sync server: two people's engines, each
	with the real view, session and presence, bound by the real `ViewBindings`, on real timers. What each sees is what the
	grid draws (`SheetPresence.typing`). `typing-live.test.ts` has the many cases, over a network of its own.

	→ NOTE: each device's line to the server is a real WebSocket, passed through `Line`, which can be slow, fall silent or
	  break off.
*/

setDefaultTimeout(30_000)

/** One device's line to the server: every WebSocket it opens goes through it. */
class Line {
	/** How long each message takes, each way, in ms. */
	delayMs = 0
	/** Nothing passes any more, and nobody is told (a phone out of reach). */
	silent = false
	/** No connection can be made. */
	down = false
	#open = new Set<WebSocket>()

	/** The device's sockets (`JoinOptions.socket`). */
	readonly socket = (url: string): SocketLike => {
		const ws = new WebSocket(this.down ? 'ws://127.0.0.1:1/' : url)
		this.#open.add(ws)
		/** Runs `pass` once a message sent now has arrived; in the order sent, as timers of one length run. */
		const after = (pass: () => void) => {
			if (this.silent) return
			if (this.delayMs) setTimeout(() => !this.silent && pass(), this.delayMs)
			else pass()
		}
		const socket: SocketLike = {
			set binaryType(type: string) {
				ws.binaryType = type as BinaryType
			},
			get binaryType() {
				return ws.binaryType
			},
			get readyState() {
				return ws.readyState
			},
			send: (data) => after(() => ws.readyState === WebSocket.OPEN && ws.send(data as string)),
			close: (code, reason) => ws.close(code, reason),
			onopen: null,
			onmessage: null,
			onclose: null,
			onerror: null
		}
		ws.onopen = (event) => socket.onopen?.(event)
		ws.onmessage = (event) => after(() => socket.onmessage?.(event))
		ws.onerror = (event) => socket.onerror?.(event)
		ws.onclose = (event) => {
			this.#open.delete(ws)
			socket.onclose?.(event)
		}
		return socket
	}

	/** @description The connection breaks off, and none can be made until `mend`. */
	break(): void {
		this.down = true
		for (const ws of this.#open) ws.close()
	}

	/** @description Connections can be made again, and pass everything at once. */
	mend(): void {
		this.down = this.silent = false
		this.delayMs = 0
	}
}

/** Real time, with a frame every 8 ms, as no window draws here. */
const playing: PlaybackClock = {
	now: () => performance.now(),
	frame: (fn) => playing.later(fn, 8),
	later(fn, ms) {
		const timer = setTimeout(fn, ms)
		return () => clearTimeout(timer)
	}
}

/** One person with the spreadsheet open. */
interface Pane {
	device: TestDevice
	line: Line
	view: SheetView
	presence: SheetPresence
	bindings: ViewBindings
	/** What this person is shown of what others type: `C2 hel`, by cell. */
	readonly sees: string[]
	/** Everything this pane has shown since it opened, each time it changed. */
	readonly shown: string[]
	/** The note's text in this device's document. */
	readonly note: string
	/** A cell's input here ('' for none). */
	input(cell: string): string
	/** Starts typing in `cell`, one key every `every` ms; `text` stays in the editor. */
	type(cell: string, text: string, every?: number): Promise<void>
	close(): void
}

let code: SheetCode
let world: World
let arthur: { device: TestDevice; line: Line }
let basia: { device: TestDevice; line: Line }
const panes: Pane[] = []
const timers = globalThis as { window?: unknown }
const hadWindow = 'window' in timers

beforeAll(async () => {
	timers.window ??= globalThis
	code = await loadSheetCode()
	world = new World()
	const lines = [new Line(), new Line()]
	const laptop = await world.setup('Arthur', { socket: lines[0].socket })
	await online(laptop)
	const other = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia', { socket: lines[1].socket })
	await online(other)
	arthur = { device: laptop, line: lines[0] }
	basia = { device: other, line: lines[1] }
	await until(() => laptop.engine.connected && other.engine.connected)
})
afterEach(async () => {
	for (const pane of panes.splice(0)) pane.close()
	for (const { line } of [arthur, basia]) line.mend()
})
afterAll(async () => {
	await world?.stop()
	code?.remove()
	if (!hadWindow) delete timers.window
})

/** Opens the note at `path` for one person, and binds it live. */
async function open({ device, line }: { device: TestDevice; line: Line }, path: string, text: string): Promise<Pane> {
	const view = await openSheetView(code, path, text)
	const app = { workspace: { iterateAllLeaves: (fn: (leaf: { view: unknown }) => void) => fn({ view }) } }
	const bindings = new ViewBindings(app as never, () => device.engine)
	const presence = new code.SheetPresence(view.session, { sending: realPresenceClock, playing })
	await bindings.refresh()
	await until(() => view.session.live !== null)

	const shown: string[] = []
	/** What is shown now, noted in `shown`: what a test saw is in there, however late the next look. */
	const look = () => {
		const now = (presence.typing ?? []).map(({ row, col, text }) => `${String.fromCharCode(65 + col)}${row + 1} ${text}`).sort()
		if (now.join(', ') !== (shown.at(-1) ?? '')) shown.push(now.join(', '))
		return now
	}
	const looking = setInterval(look, 2)
	const pane: Pane = {
		device,
		line,
		view,
		presence,
		bindings,
		shown,
		get sees() {
			return look()
		},
		get note() {
			return view.liveText()
		},
		input: (cell) => view.session.spreadsheet.cells.find((c) => c.sheet === 's1' && c.cell === cell)?.input ?? '',
		async type(cell, text, every = 90) {
			const { row, col } = parseCell(cell)!
			view.session.select({ row, col })
			for (let length = 1; length <= text.length; length++) {
				if (length === 1) view.session.startEdit({ text: text[0] })
				else view.session.updateEdit(text.slice(0, length), length)
				await Bun.sleep(every)
			}
		},
		close() {
			clearInterval(looking)
			bindings.unbindAll()
			presence.stop()
		}
	}
	panes.push(pane)
	return pane
}

let count = 0
/** A spreadsheet of its own, open at both people. */
async function both(): Promise<[Pane, Pane]> {
	const path = `Sheet ${++count}.md`
	const text = `---\noxidian-sheet: true\n---\n${sheetBlock(spreadsheetWith({ A1: 'name', B1: 'qty', A2: 'pen', B2: '3', A3: 'ink', B3: '1' }))}\n`
	arthur.device.fs.put(path, text)
	await world.settle()
	await until(() => basia.device.fs.files.has(path))
	const panes: [Pane, Pane] = [await open(arthur, path, text), await open(basia, path, text)]
	// (Each asks the server once whether it has the note's properties: what is typed goes from then on.)
	await until(() => panes.every((pane) => pane.view.session.live?.propertiesWait?.() === null))
	return panes
}

/** `C2 h`, `C2 he`, …: a text as each key adds to it, over its cell. */
const keys = (cell: string, text: string) => Array.from(text, (_, i) => `${cell} ${text.slice(0, i + 1)}`)

/** The note as the server has it, read by neither person's view. */
const served = (pane: Pane) => pane.device.engine.openNote(pane.view.liveFile()!).then((note) => note!.segments().join(''))

describe('someone typing in a cell, through the server', () => {
	test('the other person sees every key before Enter, in order, and the note holds none of it; on Enter the cell has it', async () => {
		const [a, b] = await both()
		const before = [a.note, b.note]
		await a.type('C2', 'hello')
		await until(() => b.sees.length > 0 && b.sees[0] === 'C2 hello')
		expect(b.shown).toEqual(keys('C2', 'hello'))
		expect([b.input('C2'), await served(b)]).toEqual(['', before[1]])

		a.view.session.commitEdit('enter')
		await until(() => b.input('C2') === 'hello' && b.sees.length === 0)
		// (Nothing in between: the text stood over its cell until the cell held it.)
		expect(b.shown).toEqual([...keys('C2', 'hello'), ''])
		await until(() => a.note === b.note)
	})

	test('keys as fast as they come: they are seen one by one all the same (mutant: only the text each packet ends with)', async () => {
		const [a, b] = await both()
		await a.type('C2', 'as fast as fingers go', 35)
		await until(() => b.sees[0] === 'C2 as fast as fingers go')
		// (A frame that comes late on a busy machine shows two keys at once. Each packet's last alone would be one in three.)
		const every = keys('C2', 'as fast as fingers go')
		expect(b.shown).toEqual(every.filter((text) => b.shown.includes(text)))
		expect(b.shown.length).toBeGreaterThan(every.length * 0.6)
	})

	test('on a slow line: later, but every key, and the cell never empty between the text and what was entered', async () => {
		const [a, b] = await both()
		a.line.delayMs = b.line.delayMs = 250
		await a.type('C2', 'slow')
		expect(b.shown.at(-1)).not.toBe('C2 slow')
		await until(() => b.sees[0] === 'C2 slow')
		const empty: number[] = []
		const looking = setInterval(() => !b.sees.length && !b.input('C2') && empty.push(performance.now()), 2)
		a.view.session.commitEdit('enter')
		await until(() => b.input('C2') === 'slow' && b.sees.length === 0, 5000)
		clearInterval(looking)
		expect(empty).toEqual([])
		expect(b.shown).toEqual([...keys('C2', 'slow'), ''])
	})

	test('Escape: gone at once, and the note as it was at both and at the server', async () => {
		const [a, b] = await both()
		const before = a.note
		await a.type('B2', '31')
		await until(() => b.sees[0] === 'B2 31')
		a.view.session.cancelEdit()
		await until(() => b.sees.length === 0, 600)
		await Bun.sleep(400)
		expect([b.sees, b.input('B2'), a.note, b.note, await served(b)]).toEqual([[], '3', before, before, before])
	})

	for (const [how, away] of [
		['the line breaks off', (line: Line) => line.break()],
		['the line falls silent', (line: Line) => void (line.silent = true)]
	] as const) {
		test(`${how} in the middle: nothing is left standing, in the note either; back again, it goes on`, async () => {
			const [a, b] = await both()
			const before = b.note
			await a.type('C3', 'half')
			await until(() => b.sees[0] === 'C3 half')
			away(a.line)
			// (The server tells nobody that a device is gone: the text goes as nothing more is heard of it, `draftTimeoutMs`.)
			await until(() => b.sees.length === 0, draftTimeoutMs + 1000)
			await Bun.sleep(300)
			expect([b.sees, b.note, await served(b)]).toEqual([[], before, before])

			// (He goes on typing meanwhile; the connection is made again, and what he enters arrives.)
			a.view.session.updateEdit('half a', 6)
			a.line.break()
			a.line.mend()
			a.device.engine.nudge()
			await until(() => a.device.engine.connected && b.sees[0] === 'C3 half a', 15_000)
			a.view.session.commitEdit('enter')
			await until(() => b.input('C3') === 'half a' && b.sees.length === 0, 5000)
		})
	}

	test('somebody who closes the note in the middle leaves nothing behind', async () => {
		const [a, b] = await both()
		const before = b.note
		await a.type('C3', 'half')
		await until(() => b.sees[0] === 'C3 half')
		a.close()
		await until(() => b.sees.length === 0, 1000)
		expect([b.note, await served(b)]).toEqual([before, before])
	})

	/** The note open in a second pane at `pane`'s person, in the same bindings, which that person used last in the first. */
	async function split(pane: Pane) {
		const view = await openSheetView(code, pane.view.liveFile()!, pane.note)
		const presence = new code.SheetPresence(view.session, { sending: realPresenceClock, playing })
		const views = [pane.view, view]
		const app = { workspace: { iterateAllLeaves: (fn: (leaf: { view: unknown }) => void) => views.forEach((view) => fn({ view })) } }
		pane.bindings.unbindAll()
		pane.bindings = new ViewBindings(app as never, () => pane.device.engine)
		await pane.bindings.refresh()
		await until(() => !!pane.view.session.live && !!view.session.live)
		pane.presence.focus()
		return {
			presence,
			/** The second pane closes. */
			async close() {
				views.pop()
				await pane.bindings.refresh()
				presence.stop()
			}
		}
	}

	test('a second pane of the note closes in the middle: the text shows once, and is gone at once after Escape', async () => {
		const [a, b] = await both()
		const second = await split(a)
		await a.type('C2', 'hel')
		await until(() => b.sees[0] === 'C2 hel')
		await second.close()
		a.view.session.updateEdit('hello', 5)
		await until(() => b.sees.includes('C2 hello'))
		expect(b.sees).toEqual(['C2 hello'])
		expect(b.shown.filter((now) => now.includes(','))).toEqual([])
		a.view.session.cancelEdit()
		await until(() => b.sees.length === 0, 600)
	})

	test('a second pane of the note is used in the middle, then the first again: what is typed there shows again', async () => {
		const [a, b] = await both()
		const second = await split(a)
		await a.type('C2', 'hel')
		await until(() => b.sees[0] === 'C2 hel')
		second.presence.focus()
		await until(() => b.sees.length === 0)
		a.presence.focus()
		a.view.session.updateEdit('hello', 5)
		await until(() => b.sees[0] === 'C2 hello')
		a.view.session.commitEdit('enter')
		await until(() => b.input('C2') === 'hello' && b.sees.length === 0)
		second.presence.stop()
	})

	test('both in the same cell: each keeps their own text and sees the other’s; both entered, both end with the same', async () => {
		const [a, b] = await both()
		await Promise.all([a.type('C2', 'mine'), b.type('C2', 'yours')])
		await until(() => a.sees[0] === 'C2 yours' && b.sees[0] === 'C2 mine')
		expect([a.view.session.editing?.text, b.view.session.editing?.text]).toEqual(['mine', 'yours'])
		expect([a.shown, b.shown]).toEqual([keys('C2', 'yours'), keys('C2', 'mine')])

		a.view.session.commitEdit('enter')
		await until(() => b.sees.length === 0)
		expect(b.view.session.editing?.text).toBe('yours')
		b.view.session.commitEdit('enter')
		await until(() => a.sees.length === 0 && a.input('C2') === b.input('C2') && a.note === b.note)
		expect(a.input('C2')).toBe('yours')
	})
})
