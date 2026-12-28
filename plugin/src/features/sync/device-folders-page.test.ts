/*
	──────────────────────────────
	  Folders not kept here, on the page
	──────────────────────────────
	Mounts the real sync settings on happy-dom, opened before sync runs on this device: the part about folders is there from the beginning,
	says what it waits for, and has its list as soon as sync has loaded.
*/

import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { SyncProgress } from '@oxidian/sync-client'
import { withDefaults } from '../../settings/settings'
import type { SettingsStore } from '../../settings/settings-store.svelte'
import { compileComponent, type CompiledComponent } from '../../testing/rune-modules'
import { settle, useTestDom, window } from '../maths-editor/test-dom'
import type { SyncController } from './index'
import { standOf } from './stand'

useTestDom()
Object.assign(globalThis, { Text: window.Text, Comment: window.Comment, HTMLTemplateElement: window.HTMLTemplateElement })

let page: CompiledComponent<{ sync: SyncController; settings: SettingsStore; yaosEnabled: boolean }>
beforeAll(async () => void (page = await compileComponent(import.meta.dir, 'SyncSettings')), 60_000)
afterAll(() => page.remove())

const engine = {
	connected: false,
	demandDays: () => 30,
	deviceModes: () => [{ path: 'Archive', mode: 'skip' }],
	onDevice: () => ({ files: 0, bytes: 0, isCounted: true }),
	placeholders: () => [],
	filesIn: () => ({ here: 0, waiting: 0, isCounted: true }),
	api: { recovery: async () => ({ created: null }) }
}
const listeners = new Set<() => void>()
/** Sync on a device that has joined, as the page needs it. */
const sync = {
	device: { deviceName: 'Laptop', device: { deviceId: 'd1', personId: 'p1', vault: 'v', server: 'https://sync.example' }, keys: { publicKey: 'k' } },
	engine: null as unknown,
	starting: true,
	progress: null as SyncProgress | null,
	get stand() {
		return standOf({ joined: true, note: null, held: null, starting: this.starting, problem: null, progress: this.progress })
	},
	agents: null,
	sharing: { configDir: '.obsidian' },
	pendingNames: {},
	pendingInvite: '',
	pendingSetup: null,
	defaultDeviceName: () => 'Laptop',
	waitingForWifi: () => new Map(),
	networkNow: () => ({ stale: false }),
	mobileData: async () => null,
	whoAmI: async () => null,
	yaosState: async () => ({ installed: false }),
	serverVersion: async () => null,
	people: async () => null,
	recoveryLink: async () => null,
	phones: async () => [],
	onChange: (run: () => void) => (listeners.add(run), () => void listeners.delete(run))
}

test('on a page opened before sync runs, the list comes once it does, and what was typed stays', async () => {
	const target = document.createElement('div')
	document.body.append(target)
	const unmount = page.mount(target, { sync: sync as unknown as SyncController, settings: { data: withDefaults(null), changed: () => {} } as unknown as SettingsStore, yaosEnabled: false })
	await settle(20)
	const field = () => target.querySelector<HTMLInputElement>('.oxidian-device-folder input')!
	const says = () => target.querySelector('.oxidian-device-folder-says')!.textContent
	expect([!!field(), says()]).toEqual([true, 'Sync is still loading on this device. The list comes once it has.'])
	field().value = 'Site'
	field().dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event)

	Object.assign(sync, { engine, starting: false, progress: { connected: false, state: 'offline', incomplete: { pullFailed: null } } })
	for (const run of listeners) run()
	const list = () => [...target.querySelectorAll('.oxidian-device-folder-row')].map((group) => group.getAttribute('aria-label'))
	for (let i = 0; !list().length && i < 300; i++) await settle(10)
	expect([list(), field().value, says()!.startsWith('This device has no synced file in Site.')]).toEqual([['Archive'], 'Site', true])
	unmount()
	target.remove()
})
