import { describe, expect, test } from 'bun:test'
import { engineOptions, newPairing, storeOf, type DeviceState } from './device-store'

const state: DeviceState = {
	device: { server: 'https://sync.example.com', vault: 'family', personId: 'p', deviceId: 'd' },
	keys: { publicKey: 'k' } as DeviceState['keys'],
	deviceName: 'Laptop',
	joined: true
}
const settings = { exclusions: ' Big/\n\nTmp ', deviceFiles: 'Local.md', displayName: '', color: '#f00' }

describe("what the engine gets from this device's pairing", () => {
	test("the join choices kept with the pairing reach the engine at every start (it applies them once)", () => {
		const joinChoices = { folders: [{ path: 'Archive', mode: 'skip' as const }], quietDays: 3 }
		expect(engineOptions({ ...state, joinChoices }, settings, '.obsidian').joinChoices).toEqual(joinChoices)
		expect(engineOptions(state, settings, '.obsidian').joinChoices).toBeUndefined()
	})

	test('the rest as before: lists one per line, the device name as cursor name unless one is set', () => {
		expect(engineOptions(state, settings, '.obsidian')).toEqual({
			device: state.device,
			configDir: '.obsidian',
			exclusions: ['Big/', 'Tmp'],
			deviceFiles: ['Local.md'],
			adoptConfig: true,
			joinChoices: undefined,
			presence: { name: 'Laptop', color: '#f00' }
		})
		expect(engineOptions({ ...state, joined: undefined }, { ...settings, displayName: 'Arthur' }, '.obsidian')).toMatchObject({
			adoptConfig: false,
			presence: { name: 'Arthur' }
		})
	})
})

describe("the engine's database", () => {
	test('a new pairing gets its own: the same person joining the same vault again never finds the old one', () => {
		const first = newPairing(state)
		const again = newPairing({ ...state, device: { ...state.device, deviceId: 'd2' } })
		expect(storeOf(first)).toBe('oxidian-sync/family/p/d')
		expect(storeOf(again)).toBe('oxidian-sync/family/p/d2')
	})

	test('a device paired before pairings had one keeps its old database, so an upgrade resyncs nothing', () => {
		expect(storeOf(state)).toBe('oxidian-sync/family/p')
	})
})
