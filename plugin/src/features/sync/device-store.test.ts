import { describe, expect, test } from 'bun:test'
import { engineOptions, loadDevice, newPairing, saveDevice, storeOf, type DeviceState } from './device-store'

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
			// (And what a system keeps at the top of a drive, for a vault that is one.)
			exclusions: ['Big/', 'Tmp', '$RECYCLE.BIN', '$Recycle.Bin', 'System Volume Information'],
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

describe('saving the pairing', () => {
	/** Obsidian's local storage; `sticks: false` drops what's saved, as a full or blocked storage would, silently. */
	const storage = (sticks = true) => {
		const local = new Map<string, unknown>()
		return {
			loadLocalStorage: (key: string) => local.get(key) ?? null,
			saveLocalStorage: (key: string, value: unknown) => void (sticks && (value === null ? local.delete(key) : local.set(key, value)))
		}
	}

	test('a new pairing is saved with its database and read back', () => {
		const app = storage()
		saveDevice(app, newPairing(state))
		expect(loadDevice(app)?.store).toBe('oxidian-sync/family/p/d')
		saveDevice(app, null)
		expect(loadDevice(app)).toBeNull()
	})

	test('a pairing without a database of its own is refused, loudly', () => {
		expect(() => saveDevice(storage(), state)).toThrow('a sync database of its own')
	})

	test("a pairing that didn't stick is an error, not a joined device", () => {
		expect(() => saveDevice(storage(false), newPairing(state))).toThrow("couldn't save this device's pairing")
	})

	test("moving a pairing to its own database didn't stick while the old one is still there: an error too", () => {
		// The same device's old pairing, without a database of its own: reading back the same device isn't enough.
		const app = storage()
		app.saveLocalStorage('oxidian-sync-device', state)
		const dropping = { ...app, saveLocalStorage: () => {} }
		expect(() => saveDevice(dropping, newPairing(state))).toThrow("couldn't save this device's pairing")
	})
})
