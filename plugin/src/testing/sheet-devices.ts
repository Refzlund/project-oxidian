/*
	──────────────────────────────
	  Several devices, one sheet
	──────────────────────────────
	Devices with one spreadsheet note open live, for tests of what they show each other: each has the REAL view
	(`SheetView`), session (`SheetSession`) and presence (`SheetPresence`), bound as `ViewBindings` binds a view, on a
	document and an awareness of its own. The network between them is this file's: every update waits in a queue
	until the test passes it on, so a change can be made to arrive before or after what somebody types.

	→ KEY: nothing is mocked for the process. `view.ts` is loaded as a copy whose imports of Obsidian, the mount and the
	  rune modules are pointed elsewhere; every other module is the one the test itself imports, so notes kept on
	  spreadsheets (`lineOpBetween`) are seen by both.
	→ NOTE: presence runs on a clock the test moves (`run`). The agreement of row changes (`barrier.ts`) runs on real
	  timers, which only matter when a device never answers.
*/

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as Yjs from 'yjs'
import type * as Protocol from 'y-protocols/awareness'
import { Notice } from 'obsidian'
import type { LiveText } from '@oxidian/sync-client'
import type { SheetPresence, SheetPresenceClocks } from '../features/sheets/peers.svelte'
import type { SheetSession } from '../features/sheets/session.svelte'
import type { SheetView } from '../features/sheets/view'
import type { Spreadsheet } from '../features/sheets/model'
import { parseCell } from '../features/sheets/address'
import { handClock, type HandClock } from './hand-clock'
import { compileRunes, type CompiledRunes } from './rune-modules'

/** The classes the devices are made of, loaded once per test file. */
export interface SheetCode {
	SheetView: new (leaf: never, plugin: never, cells: never, modes: never) => SheetView
	SheetSession: new (host: never) => SheetSession
	SheetPresence: new (session: SheetSession, clocks?: SheetPresenceClocks, windowInUse?: () => boolean) => SheetPresence
	LiveText: typeof LiveText
	/** Yjs and its awareness as that code has them: a document of one copy of Yjs means nothing to another. */
	Y: typeof Yjs
	protocol: typeof Protocol
	/** Every notice any device showed. */
	notices: string[]
	/** Deletes what was written to load them. */
	remove(): void
}

/** Where a copy of `view.ts` finds its own stand-ins (module texts can't close over anything). */
const shared = globalThis as unknown as Record<string, Record<string, unknown>>

/** Obsidian's module for the copied view: the preload's stand-in, with a `TextFileView` that opens and saves a text. */
const obsidianText = (key: string) => `import * as base from 'obsidian'
export * from 'obsidian'
export class Component { load() {} unload() {} }
export class Scope { register() {} }
export class Notice { constructor(message) { globalThis['${key}'].notices.push(message) } }
export const debounce = (fn) => Object.assign(() => fn(), { cancel() {}, run() {} })
export class TextFileView {
	constructor(leaf) { this.app = leaf.app; this.file = null; this.data = ''; this.contentEl = { addClass() {}, empty() {} } }
	registerEvent() {}
	register() {}
	requestSave() {}
	onPaneMenu() {}
	setEphemeralState() {}
	async onUnloadFile() {}
	async loadFile(file, text) { this.file = file; this.data = text; this.setViewData(text, true) }
}
`

/**
 * @description Loads the view, session and presence for `sheetDevices`.
 * @param source - the `plugin/src` folder to load them from (another checkout's, to test two versions together)
 */
export async function loadSheetCode(source = join(import.meta.dir, '..')): Promise<SheetCode> {
	const here = join(source, 'features', 'sheets')
	const key = `sheetDevices:${Math.random().toString(36).slice(2)}`
	const notices: string[] = []
	const giveBack = noticeElements()
	const runes: CompiledRunes = await compileRunes(here, ['session', 'markdown-cells', 'peers', 'formula-bar'])
	const session = await runes.load<Record<string, unknown>>('session')
	shared[key] = { notices, session, bar: await runes.load<Record<string, unknown>>('formula-bar') }

	const folder = mkdtempSync(join(tmpdir(), 'oxidian-sheet-devices-'))
	const stubs: Record<string, string> = {
		obsidian: obsidianText(key),
		'./mount': 'export const mountSheet = () => () => {}\nexport const mountSheetTable = () => () => {}\n',
		'./session.svelte': `export const SheetSession = globalThis['${key}'].session.SheetSession\nexport const registerShortcuts = () => {}\n`,
		'./formula-bar.svelte': `export const formulaBarOf = globalThis['${key}'].bar.formulaBarOf\n`
	}
	const names = Object.keys(stubs)
	await Promise.all(names.map((name, i) => Bun.write(join(folder, `stub${i}.js`), stubs[name])))
	const text = new Bun.Transpiler({ loader: 'ts' }).transformSync(await Bun.file(join(here, 'view.ts')).text())
	const linked = text.replace(/(from\s*|import\s+)["']([^"']+)["']/g, (_, lead: string, specifier: string) => {
		const stub = names.indexOf(specifier)
		return `${lead}${JSON.stringify(stub < 0 ? Bun.resolveSync(specifier, here) : `./stub${stub}.js`)}`
	})
	await Bun.write(join(folder, 'view.js'), linked)
	const view = await import(join(folder, 'view.js'))
	const presence = await runes.load<Record<string, unknown>>('peers')
	const live = await import(Bun.resolveSync('@oxidian/sync-client', source))
	return {
		SheetView: view.SheetView,
		SheetSession: session.SheetSession as SheetCode['SheetSession'],
		SheetPresence: presence.SheetPresence as SheetCode['SheetPresence'],
		LiveText: live.LiveText,
		Y: await import(Bun.resolveSync('yjs', source)),
		protocol: await import(Bun.resolveSync('y-protocols/awareness', source)),
		notices,
		remove() {
			giveBack()
			runes.remove()
			rmSync(folder, { recursive: true, force: true })
			delete shared[key]
		}
	}
}

/**
 * Gives the preload's stand-in for Obsidian's `Notice` what `sheet-notice.ts` uses of one (the elements a notice
 * offering lost text touches, and hiding), where it has none.
 * @returns takes them away again
 */
function noticeElements(): () => void {
	const element = (): unknown => ({ classList: { add() {} }, addEventListener() {}, insertBefore() {}, ownerDocument: { createElement: element } })
	const added = (['containerEl', 'messageEl', 'hide'] as const).filter((name) => !(name in Notice.prototype))
	for (const name of added) Object.defineProperty(Notice.prototype, name, name === 'hide' ? { value() {}, configurable: true } : { get: element, set() {}, configurable: true })
	return () => added.forEach((name) => delete (Notice.prototype as unknown as Record<string, unknown>)[name])
}

/** @description Opens the note at `path`, holding `text`, in a spreadsheet view of its own, bound to nothing yet. */
export async function openSheetView(code: SheetCode, path: string, text: string): Promise<SheetView> {
	const app = {
		vault: { read: async () => text, modify: async () => {} },
		metadataCache: { on: () => ({}), getFileCache: () => null },
		workspace: { on: () => ({}), trigger() {} },
		scope: {},
		loadLocalStorage: () => true,
		saveLocalStorage() {}
	}
	const plugin = { app, settings: { data: { wysiwyg: {} }, onChange: () => () => {} } }
	const view = new code.SheetView({ app } as never, plugin as never, {} as never, {} as never)
	await view.onOpen()
	await (view as unknown as { loadFile(file: unknown, text: string): Promise<void> }).loadFile({ path, basename: path.replace(/\.md$/, ''), extension: 'md' }, text)
	return view
}

/** What travels between two devices: the note's changes, or presence. */
export type Kind = 'doc' | 'presence'
/** One update on its way. */
interface Sent {
	from: SheetDevice
	to: SheetDevice
	kind: Kind
	bytes: Uint8Array
	/** When it may arrive, on the devices' clock. */
	due: number
}

/** The devices on one note, and the network between them. */
export class SheetDevices {
	readonly clock: HandClock = handClock()
	readonly devices: SheetDevice[] = []
	/**
	 * The note's document in two segments, as one past 512 KB is: a change of rows or columns then goes with nothing beside
	 * the text (set before the first device joins).
	 */
	twoSegments = false
	#way: Sent[] = []
	/** How many updates of each kind each device has sent, by its name. */
	readonly sent = new Map<string, Record<Kind, number>>()
	#held = new Set<string>()
	/** Devices whose next change of rows is to be held back once made (`holdNext`), with the sheet each has till then. */
	#holdNext = new Map<SheetDevice, { from: Spreadsheet; to?: SheetDevice }>()
	/** How long an update takes to arrive, in ms of the devices' clock. */
	delay: (kind: Kind) => number = () => 0

	/**
	 * @param clientOf - the client id of the nth device to join: who wins where two changes race goes by it, so a test
	 *   runs the same way every time
	 */
	constructor(readonly clientOf: (nth: number) => number = (nth) => nth + 1) {}

	/** @description Another device opens the note, taking the document the others have. */
	async join(code: SheetCode, name: string, text: string, readOnly = false): Promise<SheetDevice> {
		const device = new SheetDevice(this, code, name, text, readOnly)
		const first = this.devices[0]
		if (first) code.Y.applyUpdate(device.doc, first.code.Y.encodeStateAsUpdate(first.doc), 'join')
		else {
			const cut = this.twoSegments ? text.indexOf('\n', Math.floor(text.length / 2)) + 1 : text.length
			device.doc.getText('content').insert(0, text.slice(0, cut))
			if (this.twoSegments) device.doc.getText('content2').insert(0, text.slice(cut))
		}
		this.devices.push(device)
		await device.open(text)
		for (const other of this.devices) if (other !== device) code.protocol.applyAwarenessUpdate(device.awareness, other.presenceNow(), 'remote')
		await this.run(400)
		return device
	}

	/** @description Another pane of the note on `device`: a view, session and presence of its own on the same document. */
	async split(device: SheetDevice): Promise<SheetDevice> {
		const pane = new SheetDevice(this, device.code, device.name, device.text, device.readOnly, device)
		await pane.open(device.note)
		await this.run(100)
		return pane
	}

	/** @description Keeps `kind` updates from `from` to `to` (every device when absent) back until `release`. */
	hold(from: SheetDevice, kind: Kind, to?: SheetDevice): void {
		for (const other of to ? [to] : this.devices) this.#held.add(`${from.name}>${other.name}:${kind}`)
	}

	/**
	 * @description Keeps the next change `from` makes, and the note's changes after it, back until `release`: what goes
	 *   before it still travels, so a change of rows is agreed with the others as ever.
	 */
	holdNext(from: SheetDevice, to?: SheetDevice): void {
		this.#holdNext.set(from, { from: from.session.spreadsheet, to })
	}

	/** @description Lets everything held arrive, in the order it was sent. */
	async release(): Promise<void> {
		this.#held.clear()
		this.#holdNext.clear()
		await this.settle()
	}

	/** @description What is on its way to or from `device` never arrives. */
	lose(device: SheetDevice): void {
		this.#way = this.#way.filter((sent) => sent.from !== device && sent.to !== device)
	}

	/** Puts an update from `from` on its way to every other device. */
	send(from: SheetDevice, kind: Kind, bytes: Uint8Array): void {
		const sent = this.sent.get(from.name) ?? { doc: 0, presence: 0 }
		sent[kind]++
		this.sent.set(from.name, sent)
		const due = this.clock.now() + this.delay(kind)
		const next = this.#holdNext.get(from)
		if (kind === 'doc' && next && from.session.spreadsheet !== next.from) {
			this.#holdNext.delete(from)
			this.hold(from, 'doc', next.to)
		}
		for (const to of this.devices) if (to !== from && !from.offline && !to.offline) this.#way.push({ from, to, kind, bytes, due })
	}

	/** @description Passes on everything due and not held, and lets each device take it in, until nothing is left. */
	async settle(): Promise<void> {
		for (;;) {
			// (Effects and microtasks run, then what they sent.)
			await new Promise((done) => setImmediate(done))
			// (One device's updates of one kind arrive in the order they were sent, whatever their delays.)
			const waiting = new Set<string>()
			const next: Sent[] = []
			this.#way = this.#way.filter((sent) => {
				const lane = `${sent.from.name}>${sent.to.name}:${sent.kind}`
				if (sent.due > this.clock.now() || this.#held.has(lane) || waiting.has(lane)) {
					waiting.add(lane)
					return true
				}
				next.push(sent)
				return false
			})
			if (!next.length) return
			for (const { to, kind, bytes } of next) {
				if (to.offline) continue
				if (kind === 'doc') to.code.Y.applyUpdate(to.doc, bytes, 'remote')
				else to.code.protocol.applyAwarenessUpdate(to.awareness, bytes, 'remote')
			}
		}
	}

	/** @description Lets `ms` pass in steps of 10 ms, passing on what is due at each; `each` runs after every step. */
	async run(ms: number, each?: () => void): Promise<void> {
		await this.settle()
		for (let gone = 0; gone < ms; gone += 10) {
			this.clock.advance(10)
			await this.settle()
			each?.()
		}
	}

	/** @description Every device leaves. */
	close(): void {
		for (const device of this.devices) device.close()
	}
}

/** One device with the note open. */
export class SheetDevice {
	readonly doc: Yjs.Doc
	readonly awareness: Protocol.Awareness
	/** Cut off from the others: nothing it sends goes, nothing arrives. */
	offline = false
	/** Whether the window this pane is in has the focus (another window of the same device may). */
	windowInUse = true
	view!: SheetView
	presence!: SheetPresence
	#live: LiveText | null = null

	constructor(
		readonly net: SheetDevices,
		readonly code: SheetCode,
		readonly name: string,
		readonly text: string,
		readonly readOnly: boolean,
		beside?: SheetDevice
	) {
		// (Another pane of a note on one device shares its document and awareness.)
		this.doc = beside?.doc ?? new code.Y.Doc()
		this.awareness = beside?.awareness ?? new code.protocol.Awareness(this.doc)
		if (beside) return
		this.doc.clientID = this.awareness.clientID = net.clientOf(net.devices.length)
		this.awareness.states.clear()
		this.awareness.meta.clear()
		this.awareness.setLocalState({})
		this.doc.on('update', (bytes: Uint8Array, origin: unknown) => origin !== 'remote' && origin !== 'join' && net.send(this, 'doc', bytes))
		this.awareness.on('update', (_: unknown, origin: unknown) => origin !== 'remote' && origin !== 'gone' && net.send(this, 'presence', this.presenceNow()))
		this.awareness.setLocalStateField('user', { name, color: '#3949ab' })
	}

	/** This device's presence, as it goes to the others. */
	presenceNow(): Uint8Array {
		return this.code.protocol.encodeAwarenessUpdate(this.awareness, [this.awareness.clientID])
	}

	get session(): SheetSession {
		return this.view.session
	}

	/** Opens the note in a view and binds it, as `ViewBindings.attach` does. */
	async open(text: string): Promise<void> {
		this.view = await openSheetView(this.code, 'Sheet.md', text)
		this.presence = new this.code.SheetPresence(this.session, { sending: this.net.clock, playing: this.net.clock }, () => this.windowInUse)
		this.bind()
	}

	/** Binds the view live. */
	bind(): void {
		const { view, awareness } = this
		let live: LiveText | null = null
		const note = {
			fileId: 'sheet',
			level: this.readOnly ? 'read' : 'edit',
			awareness,
			segments: () => this.segments,
			keys: () => this.segments.map((_, i) => `sheet${i || ''}`),
			ready: () => true,
			onLayout() {},
			onClosed() {},
			close() {},
			release() {}
		}
		view.liveAttach({
			changed: () => live?.changed(),
			awareness,
			readOnly: this.readOnly,
			fileId: 'sheet',
			mark: () => live?.mark?.() ?? null,
			covers: (mark: never) => live?.covers?.(mark) ?? null,
			// (No server here to have them or not.)
			propertiesWait: () => null
		} as never)
		live = new this.code.LiveText(note as never, {
			text: () => view.liveText(),
			incoming: (text: string, arrived: never) => view.liveIncoming(text, arrived),
			sent: (text: string) => view.liveSent(text),
			valid: () => true,
			ops: () => view.liveOps() as never,
			held: () => view.liveHeld(),
			withholds: () => (view as { liveWithholds?(): boolean }).liveWithholds?.() === true
		} as never)
		this.#live = live
	}

	/** @description Starts typing in `cell`, replacing what it holds. */
	start(cell: string, text = ''): void {
		const at = parseCell(cell)!
		this.session.select({ row: at.row, col: at.col })
		this.session.startEdit({ text })
	}

	/** @description The text being typed is `text` now. */
	type(text: string): void {
		this.session.updateEdit(text, text.length)
	}

	/** @description Another person's change of the spreadsheet made here, as the session makes one. */
	apply(change: (spreadsheet: Spreadsheet) => Spreadsheet): void {
		this.session.apply(change)
	}

	/** A cell's input here ('' for none). */
	input(cell: string): string {
		return this.session.spreadsheet.cells.find((c) => c.sheet === 's1' && c.cell === cell)?.input ?? ''
	}

	/** The note's text in this device's document, in its segments (`SheetDevices.twoSegments`). */
	get segments(): Yjs.Text[] {
		return ['content', ...(this.net.twoSegments ? ['content2'] : [])].map((name) => this.doc.getText(name))
	}

	/** The note's text as this device's document has it. */
	get note(): string {
		return this.segments.join('')
	}

	/** What this device shows others typing: `B3 hello`, by cell. */
	get typing(): string[] {
		return (this.presence.typing ?? []).map(({ row, col, text, long }) => `${String.fromCharCode(65 + col)}${row + 1} ${long ? 'typing…' : text}`).sort()
	}

	/** @description Closes the pane: the binding lets the view go. */
	close(): void {
		this.view.liveAttach(null)
		this.#live?.close()
		this.#live = null
		this.presence.stop()
	}

	/** @description The device is gone without a word (a crash, the power): the others hear nothing more. */
	crash(): void {
		this.offline = true
	}

	/** @description The server tells the others this device's connection is gone. */
	gone(): void {
		for (const other of this.net.devices) if (other !== this) other.code.protocol.removeAwarenessStates(other.awareness, [this.awareness.clientID], 'gone')
	}

	/** @description This device loses its connection, and both sides are told: it sees nobody, nobody sees it. */
	cut(): void {
		this.offline = true
		this.net.lose(this)
		this.gone()
		for (const other of this.net.devices) if (other !== this) this.code.protocol.removeAwarenessStates(this.awareness, [other.awareness.clientID], 'gone')
	}

	/** @description The connection is back: each side gets what it missed, and sees who is there. */
	rejoin(): void {
		this.offline = false
		for (const other of this.net.devices) {
			if (other === this || other.offline) continue
			const missedHere = other.code.Y.encodeStateAsUpdate(other.doc, this.code.Y.encodeStateVector(this.doc))
			const missedThere = this.code.Y.encodeStateAsUpdate(this.doc, other.code.Y.encodeStateVector(other.doc))
			this.code.Y.applyUpdate(this.doc, missedHere, 'remote')
			other.code.Y.applyUpdate(other.doc, missedThere, 'remote')
			this.code.protocol.applyAwarenessUpdate(this.awareness, other.presenceNow(), 'remote')
			// (Its state is written again, as the engine does on connecting: a removed one is known by its clock only.)
			this.awareness.setLocalState(this.awareness.getLocalState())
		}
	}
}
