import { expect, test } from 'bun:test'
import { manifestProtocol, PROTOCOL_VERSION } from '@oxidian/protocol'
import type { EngineEvents, SyncProgress } from '@oxidian/sync-client'
import rootManifest from '../../../../manifest.json' with { type: 'json' }
import pluginManifest from '../../../manifest.json' with { type: 'json' }
import { heldText, offerSelfUpdates, reloadBlocker, updatedText, waitingText, type SelfUpdateEngine, type SelfUpdateUi } from './self-update'

/** A stand-in engine: tests fire its events and set its state. */
function fakeEngine() {
	const handlers = new Map<string, Set<(value: unknown) => void>>()
	const engine = {
		progress: { state: 'idle' as SyncProgress['state'] },
		on(event: string, fn: (value: unknown) => void) {
			const set = handlers.get(event) ?? new Set()
			set.add(fn)
			handlers.set(event, set)
			return () => void set.delete(fn)
		},
		fire<K extends keyof EngineEvents>(event: K, value: EngineEvents[K]) {
			for (const fn of handlers.get(event) ?? []) fn(value)
		},
		listeners: () => [...handlers.values()].reduce((n, set) => n + set.size, 0)
	}
	return engine
}

/** A stand-in UI: the messages on screen, in order, every message ever shown, and how many reloads happened. */
function fakeUi() {
	const shown: { text: string; reload?: () => void }[] = []
	const ever: string[] = []
	let reloads = 0
	const ui: SelfUpdateUi = {
		show(text, onReload) {
			const entry = { text, reload: onReload }
			shown.push(entry)
			ever.push(text)
			return { hide: () => void shown.splice(shown.indexOf(entry), 1) }
		},
		reload: () => void reloads++
	}
	return { ui, shown, ever, reloads: () => reloads }
}

const oxidian = { app: {}, manifest: { id: 'project-oxidian', version: '0.1.0' } } as never

function setup() {
	const engine = fakeEngine()
	const screen = fakeUi()
	const off = offerSelfUpdates(engine as unknown as SelfUpdateEngine, oxidian, screen.ui)
	return { engine, screen, off }
}

test('every build of Oxidian says the protocol it speaks, in both of its manifests', () => {
	for (const manifest of [rootManifest, pluginManifest]) expect(manifestProtocol(JSON.stringify(manifest))).toBe(PROTOCOL_VERSION)
})

test('Oxidian may reload only while sync is idle', () => {
	expect(reloadBlocker('idle')).toBeNull()
	for (const state of ['syncing', 'offline', 'paused', 'incomplete'] as const) expect(reloadBlocker(state)).toEqual(expect.any(String))
})

test('new code in place: a lasting offer to reload, which reloads at once while sync is idle', () => {
	const { engine, screen } = setup()
	engine.fire('self-updated', { version: '0.2.0' })
	expect(screen.shown.map((m) => m.text)).toEqual(['Oxidian was updated to 0.2.0. Reload to use it.'])
	screen.shown[0].reload!()
	expect(screen.reloads()).toBe(1)
	expect(screen.shown).toEqual([])
})

test('Reload pressed while edits wait to sync: not reloaded, said why, and offered again once sync is idle', () => {
	const { engine, screen } = setup()
	engine.fire('self-updated', { version: '0.2.0' })
	engine.progress.state = 'offline'
	screen.shown[0].reload!()
	expect(screen.reloads()).toBe(0)
	expect(screen.shown.map((m) => [m.text, !!m.reload])).toEqual([[waitingText('0.2.0', reloadBlocker('offline')!), false]])

	// Still not idle: nothing new.
	engine.progress.state = 'syncing'
	engine.fire('status', { state: 'syncing', connected: true })
	expect(screen.shown.map((m) => m.text)).toEqual([waitingText('0.2.0', reloadBlocker('offline')!)])

	// Idle: the offer comes back once, with its button, and now reloads.
	engine.progress.state = 'idle'
	engine.fire('status', { state: 'idle', connected: true })
	engine.fire('status', { state: 'idle', connected: true })
	expect(screen.shown.map((m) => [m.text, !!m.reload])).toEqual([[updatedText('0.2.0'), true]])
	expect(screen.ever.filter((t) => t === updatedText('0.2.0'))).toHaveLength(2)
	screen.shown[0].reload!()
	expect(screen.reloads()).toBe(1)
})

test("sync going idle doesn't offer a reload nobody asked to wait for", () => {
	const { engine, screen } = setup()
	engine.fire('status', { state: 'idle', connected: true })
	expect(screen.shown).toEqual([])
	engine.fire('self-updated', { version: '0.2.0' })
	engine.fire('status', { state: 'idle', connected: true })
	expect(screen.ever).toEqual([updatedText('0.2.0')])
})

test('a newer update replaces the offer for the older one; a build without a version is still offered', () => {
	const { engine, screen } = setup()
	engine.fire('self-updated', { version: '0.2.0' })
	engine.fire('self-updated', { version: null })
	expect(screen.shown.map((m) => m.text)).toEqual(['Oxidian was updated. Reload to use it.'])
})

test('an update held back is said with its reason, without a button, and leaves a pending offer up', () => {
	const { engine, screen } = setup()
	engine.fire('self-updated', { version: '0.2.0' })
	engine.fire('self-update-held', { version: '0.3.0', protocol: 2, serverProtocol: 1 })
	expect(screen.shown.map((m) => [m.text, !!m.reload])).toEqual([
		[updatedText('0.2.0'), true],
		["Oxidian 0.3.0 arrived from another device but isn't put in place here: it needs a newer server than this vault runs. This device keeps running Oxidian 0.1.0.", false]
	])
	expect(heldText({ version: '0.0.9', protocol: 0, serverProtocol: 1 }, '0.1.0')).toContain("it's too old for this vault's server")
	expect(heldText({ version: null, protocol: null, serverProtocol: 1 }, '0.1.0')).toBe(
		"Oxidian arrived from another device but isn't put in place here: its manifest.json can't be read, so there's no telling whether it can sync. This device keeps running Oxidian 0.1.0."
	)
})

test('stopping takes the notices down and stops listening', () => {
	const { engine, screen, off } = setup()
	engine.fire('self-updated', { version: '0.2.0' })
	engine.fire('self-update-held', { version: '0.3.0', protocol: 2, serverProtocol: 1 })
	off()
	expect(screen.shown).toEqual([])
	expect(engine.listeners()).toBe(0)
	engine.fire('self-updated', { version: '0.4.0' })
	expect(screen.shown).toEqual([])
})
