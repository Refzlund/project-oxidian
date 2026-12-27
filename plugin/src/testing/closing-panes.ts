import type { TFile } from 'obsidian'
import { online, until, World, type TestDevice } from '../../../server/tests/harness'
import { defaultSettings } from '../settings/settings'
import { ViewBindings } from '../features/sync/view-binding'
import { ViewFiles } from '../features/sync/view-files'
import { deviceVault } from './device-vault'
import { saveWaits } from './text-file-view'

/*
	──────────────────────────────
	   A pane closed while somebody else goes on
	──────────────────────────────
	One note open on two people's devices and closed on hers while he goes on, through its real view, sync's own
	`ViewBindings`, the real engine and server, and Obsidian's order of saving and letting go (`text-file-view.ts`). What
	counts is what every device's file has in the end, a third one's included, whose person did nothing.

	→ KEY: what a closed view still writes goes to the others as that person's edit. Written over what came since, it takes
	  that away from everybody, and nothing on her own device shows it.
*/

/** One pane: the note's view in it, and what its person does there. */
export interface Pane {
	/** What sync looks at in the pane (`LiveHost`); a PDF's saves by itself. */
	view: { close(): Promise<void>; save?(): Promise<void> }
	/** Puts something named `id` in the note, as its person does. */
	add(id: string): void
	/** Whether the pane shows what is named `id`. */
	has(id: string): boolean
}

/** A kind of note with a view of its own, for these tests. */
export interface NoteKind {
	path: string
	/** The note's text to begin with, holding `first`. */
	start: string
	/** The names a note's text holds. */
	names(text: string): string[]
	/** Opens the note's `file` in a new pane, as Obsidian does; sync binds it after. */
	open(app: RigApp, file: TFile): Promise<Pane>
}

/** A device's `App`, as far as the views and the PDFs' store ask it. */
export type RigApp = ReturnType<typeof obsidianOn>['app']

/** One device's Obsidian: its vault, sync's bindings, and the panes open in it. */
function obsidianOn(device: TestDevice, kind: NoteKind) {
	const { path } = kind
	const panes: Pane[] = []
	const bindings = new ViewBindings({ workspace: { iterateAllLeaves: (each: (leaf: unknown) => void) => panes.forEach(each) } } as never, () => device.engine)
	const { vault, file: fileAt, held, replaces } = deviceVault(device, (saved) => bindings.fileSaved(saved))
	// (Only the note is held: what is written beside it, such as a PDF's copy, can be.)
	held.path = path
	const noEvents = { on: () => ({}) }
	const app = {
		vault,
		metadataCache: { ...noEvents, fileToLinktext: (file: TFile) => file.name },
		workspace: { ...noEvents, trigger: () => {} },
		scope: {},
		loadLocalStorage: () => null,
		saveLocalStorage: () => {},
		/** What sync gives the views to save their files through (`plugin.sync.files`). */
		files: new ViewFiles(() => device.engine, replaces),
		/** The PDF whose annotations the note holds, for a PDF's. */
		pdf: fileAt(path.replace(/\.annotations\.md$/, ''))
	}
	return {
		app,
		/** While `now`, another program holds the file: Obsidian's writes of it fail. Those begun while `slow` take that long (ms). */
		held,
		/** Sync looks at the panes again. */
		refresh: () => bindings.refresh(),
		/** The note opened in a pane, bound live unless `alone`. */
		async open(alone = false) {
			const pane = await kind.open(app, fileAt(path))
			if (!alone) panes.push(pane)
			await bindings.refresh()
			return {
				...pane,
				/** The tab closed: the pane is gone from the window, its view let go of, then sync looks again (`layout-change`). */
				async close() {
					if (!alone) panes.splice(panes.indexOf(pane), 1)
					// (Its failing is Obsidian's to tell.)
					await pane.view.close().catch(() => {})
					await bindings.refresh()
				}
			}
		}
	}
}

/** The note open on both, as `Closing.act` finds it: his pane, hers, and her device. */
interface Open {
	his: Pane
	pane: Awaited<ReturnType<ReturnType<typeof obsidianOn>['open']>>
	hers: ReturnType<typeof obsidianOn>
}

/** One way she closes her pane. */
export interface Closing {
	when: string
	act(open: Open): Promise<void>
	/** What is in the note then, beside what he goes on with. */
	kept: string[]
}

/** Everything so far saved: a save still waiting is for what comes from here on. */
const allSaved = () => Bun.sleep(saveWaits * 1.5)

const sentFirst = async ({ his, pane }: Open) => {
	pane.add('hers1')
	await until(() => his.has('hers1'))
}

/** Does `act` with her file as `held` says for its first write; what it gives back is still under way. */
async function begunWhile({ hers }: Open, held: { now: boolean; slow: number }, act: () => Promise<void>): Promise<{ done: Promise<void> }> {
	Object.assign(hers.held, held)
	const done = act()
	await Bun.sleep(10)
	Object.assign(hers.held, { now: false, slow: 0 })
	return { done }
}

/** He adds something, and her `pane` has it and saves it. */
async function comesIn(his: Pane, pane: Pane): Promise<void> {
	his.add('his0')
	await until(() => pane.has('his0'))
	await pane.view.save?.()
}

/** The moments she may close it in; last, the one that nobody but her can know of yet. */
export const closings: readonly Closing[] = [
	{
		when: 'right after a change of hers',
		act: async (open) => {
			await sentFirst(open)
			await open.pane.close()
		},
		kept: ['hers1']
	},
	{
		when: 'with her last change not sent yet',
		act: async ({ pane }) => {
			pane.add('hers1')
			await pane.close()
		},
		kept: ['hers1']
	},
	{
		when: 'in the moment a change of his comes in',
		act: async (open) => {
			await sentFirst(open)
			for (const id of ['his0', 'his01']) open.his.add(id)
			await until(() => open.pane.has('his0'))
			await open.pane.close()
		},
		kept: ['hers1', 'his0', 'his01']
	},
	{ when: 'with nothing of hers since the last save, only his just in', act: ({ pane }) => pane.close(), kept: [] },
	{
		when: 'open in a second pane too, where she goes on',
		act: async (open) => {
			const second = await open.hers.open()
			await sentFirst(open)
			await until(() => second.has('hers1'))
			await open.pane.close()
			second.add('hers2')
		},
		kept: ['hers1', 'hers2']
	},
	{
		when: 'while another program holds the file, for a moment',
		act: async (open) => {
			await sentFirst(open)
			open.hers.held.now = true
			await open.pane.close()
			open.hers.held.now = false
		},
		kept: ['hers1']
	},
	{
		// (Sync has all of hers and lets the pane go. The save of her change comes due, waits for the last one, and runs as
		// that fails, before anybody knows that it did.)
		when: 'open in a second pane too, which saves a change of his while the last save is slow to fail',
		act: async (open) => {
			const second = await open.hers.open()
			await allSaved()
			await sentFirst(open)
			const closed = await begunWhile(open, { now: true, slow: saveWaits * 1.5 }, () => open.pane.close())
			await open.hers.refresh()
			await comesIn(open.his, second)
			await closed.done
		},
		kept: ['hers1', 'his0']
	},
	{
		// (Sync has all of hers and lets the pane go, before its last save has its turn.)
		when: 'open in a second pane too, which saves a change of his while an earlier save is slow',
		act: async (open) => {
			const second = await open.hers.open()
			await sentFirst(open)
			const saved = await begunWhile(open, { now: false, slow: saveWaits }, () => open.pane.view.save?.() ?? Promise.resolve())
			open.pane.add('hers2')
			await until(() => open.his.has('hers2'))
			const closed = open.pane.close()
			await open.hers.refresh()
			await comesIn(open.his, second)
			await Promise.all([saved.done, closed])
		},
		kept: ['hers1', 'hers2', 'his0']
	},
	{
		when: 'while another program holds the file for longer, her last change not sent yet',
		act: async ({ hers, pane }) => {
			pane.add('hers1')
			hers.held.now = true
			await pane.close()
		},
		kept: ['hers1']
	}
]

/**
 * Closes a note of `kind` as `closing` says, he adding to it before and after.
 * @returns what each device's file holds once every waiting save's time is over and all is synced, beside what it should;
 *   and every file of her device, by its path
 */
export async function closedWhile(kind: NoteKind, closing: Closing): Promise<{ have: Record<string, string[]>; want: Record<string, string[]>; hers: TestDevice['fs'] }> {
	const world = new World()
	try {
		const arthur = await world.setup('Arthur')
		await online(arthur)
		const devices = [arthur]
		for (const name of ['Basia', 'Carl']) {
			const device = await world.join(await arthur.engine.api.invite('person'), name, `${name}'s laptop`, name)
			await online(device)
			devices.push(device)
		}
		arthur.fs.put(kind.path, kind.start)
		await world.settle()
		const hers = obsidianOn(devices[1], kind)
		const open = { his: await obsidianOn(arthur, kind).open(), hers, pane: await hers.open() }

		open.his.add('his1')
		await until(() => open.pane.has('his1'))
		await closing.act(open)
		open.his.add('his2')
		await world.settle(1, false)
		open.his.add('his3')
		// (Her late save, then his own of what it brought.)
		await Bun.sleep(saveWaits * 3)
		await world.settle()

		const each = (names: (device: TestDevice) => string[]) => Object.fromEntries(devices.map((device) => [device.name, names(device).sort()]))
		return { have: each((device) => kind.names(device.fs.text(kind.path)!)), want: each(() => ['first', 'his1', 'his2', 'his3', ...closing.kept]), hers: devices[1].fs }
	} finally {
		await world.stop()
	}
}

/**
 * Closes a note of `kind` that isn't live (no sync, or its live editing off), long after a change in it, while another
 * program holds its file for a moment: the save waiting for that change would come while it is still held.
 * @returns what the file holds once every waiting save's time is over
 */
export async function closedAlone(kind: NoteKind): Promise<string[]> {
	const world = new World()
	try {
		const device = await world.setup('Basia')
		device.fs.put(kind.path, kind.start)
		const hers = obsidianOn(device, kind)
		const pane = await hers.open(true)

		pane.add('hers1')
		await Bun.sleep(saveWaits * 0.7)
		hers.held.now = true
		await pane.close()
		await Bun.sleep(saveWaits * 0.6)
		hers.held.now = false
		await Bun.sleep(saveWaits * 2)
		return kind.names(device.fs.text(kind.path)!).sort()
	} finally {
		await world.stop()
	}
}

/**
 * Closes a note of `kind` that isn't live right after a change in it, and Obsidian quits at once: nothing that waits runs any more.
 * @returns what the file holds then
 */
export async function closedThenQuit(kind: NoteKind): Promise<string[]> {
	const world = new World()
	try {
		const device = await world.setup('Basia')
		device.fs.put(kind.path, kind.start)
		const pane = await obsidianOn(device, kind).open(true)
		pane.add('hers1')
		await pane.close()
		return kind.names(device.fs.text(kind.path)!).sort()
	} finally {
		await world.stop()
	}
}

/** The plugin on a device, as far as a view asks it for its settings, and for what it saves its file through. */
export const pluginStandIn = ({ files }: RigApp) => ({ sync: { files, onChange: () => () => {} }, settings: { data: { ...defaultSettings, variables: { ...defaultSettings.variables, enabled: false } }, onChange: () => () => {} } })
