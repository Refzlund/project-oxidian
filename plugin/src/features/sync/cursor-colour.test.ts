/*
	──────────────────────────────
	  "Cursor colour", rendered
	──────────────────────────────
	Mounts the real sync settings on happy-dom, on a device that has joined and isn't connected, and chooses as a person does.
*/

import { afterAll, beforeAll, expect, test } from 'bun:test'
import { personColor } from '../../shared/person-color'
import { withDefaults } from '../../settings/settings'
import type { SettingsStore } from '../../settings/settings-store.svelte'
import { compileComponent, type CompiledComponent } from '../../testing/rune-modules'
import { settle, useTestDom, window } from '../maths-editor/test-dom'
import type { SyncController } from './index'

useTestDom()
Object.assign(globalThis, { Text: window.Text, Comment: window.Comment, HTMLTemplateElement: window.HTMLTemplateElement })

let page: CompiledComponent<{ sync: SyncController; settings: SettingsStore; yaosEnabled: boolean }>
beforeAll(async () => {
	page = await compileComponent(import.meta.dir, 'SyncSettings')
}, 60_000)
afterAll(() => page.remove())

/** Sync on a device of person `p1`, with no server to ask. */
const sync = {
	device: { deviceName: 'Laptop', device: { deviceId: 'd1', personId: 'p1', vault: 'v', server: 'https://sync.example' }, keys: { publicKey: 'k' } },
	engine: null,
	agents: null,
	stand: { is: 'off' },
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
	onChange: () => () => {}
} as unknown as SyncController

test('shows the person’s own colour until one is chosen; a chosen one stays until it is taken back', async () => {
	const target = document.createElement('div')
	document.body.append(target)
	let saved = 0
	const settings = { data: withDefaults(null), changed: () => void saved++ }
	const mounted = () => page.mount(target, { sync, settings: settings as unknown as SettingsStore, yaosEnabled: false })
	const picker = () => target.querySelector<HTMLInputElement>('input[aria-label="Cursor colour"]')!
	const automatic = () => [...target.querySelectorAll('button')].find((b) => b.textContent === 'Automatic')

	let unmount = mounted()
	await settle(20)
	expect(picker().value).toBe(personColor('', 'p1'))
	expect(automatic()).toBeUndefined()

	// The violet that everybody had before is a choice like any other when it is made here.
	picker().value = '#7c3aed'
	picker().dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event)
	expect(withDefaults(settings.data).sync).toMatchObject({ color: '#7c3aed', colorChosen: true })
	expect(saved).toBe(1)
	unmount()

	unmount = mounted()
	await settle(20)
	expect(picker().value).toBe('#7c3aed')
	automatic()!.click()
	expect(withDefaults(settings.data).sync).toMatchObject({ color: '', colorChosen: false })
	unmount()
	target.remove()
})
