import { describe, expect, test } from 'bun:test'
import { MOBILE_DATA_DEFAULTS, MOBILE_DATA_FILE, NETWORK_FILE, NETWORK_STALE_MS, type NetworkFile } from '@oxidian/protocol'
import { filesLabel, hourLabel, networkNow, readMobileData, readNetworkFile, sizeLabel, waitingText, writeMobileData } from './mobile-data'

const NOW = 1_800_000_000_000
const file = (fields: Partial<NetworkFile> = {}): NetworkFile => ({ v: 1, at: NOW - 60_000, metered: true, roaming: false, ...fields })

describe('which network the engine is told', () => {
	test('no app file (no companion app): mobile data as the phone reports it, never abroad', () => {
		expect(networkNow(true, null, NOW)).toEqual({ mobile: true, roaming: false, stale: false })
		expect(networkNow(false, null, NOW)).toEqual({ mobile: false, roaming: false, stale: false })
	})

	test("the app's recent file: metered counts as mobile data, and it says whether abroad", () => {
		expect(networkNow(false, file(), NOW)).toEqual({ mobile: true, roaming: false, stale: false })
		expect(networkNow(true, file({ roaming: true }), NOW)).toEqual({ mobile: true, roaming: true, stale: false })
		expect(networkNow(false, file({ metered: false, roaming: true }), NOW)).toEqual({ mobile: false, roaming: false, stale: false })
	})

	test('a stale file on mobile data: abroad unknown, the stricter limits, and the settings say so', () => {
		const old = file({ at: NOW - NETWORK_STALE_MS - 1, roaming: false })
		expect(networkNow(true, old, NOW)).toEqual({ mobile: true, roaming: false, roamingUnknown: true, stale: true })
		// Exactly six hours is still believed.
		expect(networkNow(true, file({ at: NOW - NETWORK_STALE_MS, roaming: true }), NOW)).toEqual({ mobile: true, roaming: true, stale: false })
		// Its stale "metered" alone doesn't make Wi-Fi mobile data.
		expect(networkNow(false, old, NOW)).toEqual({ mobile: false, roaming: false, stale: false })
	})
})

/** A vault folder's files, as Obsidian's adapter reaches them. */
function folder(files: Record<string, string> = {}) {
	const disk = new Map(Object.entries(files))
	const made: string[] = []
	return {
		disk,
		made,
		adapter: {
			exists: async (p: string) => disk.has(p) || made.includes(p),
			read: async (p: string) => disk.get(p) ?? Promise.reject(new Error('missing')),
			write: async (p: string, text: string) => void disk.set(p, text),
			mkdir: async (p: string) => void made.push(p)
		}
	}
}

describe("the files, in the vault's .oxidian folder", () => {
	test('limits absent read as the defaults; written ones carry changedAt and read back', async () => {
		const { adapter, disk, made } = folder()
		expect(await readMobileData(adapter)).toEqual(MOBILE_DATA_DEFAULTS)
		const home = { maxFileBytes: 'always' as const, bytesPerHour: 50_000_000, waitAboveFiles: 10 }
		const written = await writeMobileData(adapter, { home, roaming: MOBILE_DATA_DEFAULTS.roaming }, NOW)
		expect(made).toEqual(['.oxidian'])
		expect(disk.get(MOBILE_DATA_FILE)).toBe(
			`{"v":1,"changedAt":${NOW},"home":{"maxFileBytes":"always","bytesPerHour":50000000,"waitAboveFiles":10},"roaming":{"maxFileBytes":"never","bytesPerHour":0,"waitAboveFiles":0}}\n`
		)
		expect(await readMobileData(adapter)).toEqual(written)
	})

	test("the app's network file, or null when absent or unreadable", async () => {
		expect(await readNetworkFile(folder().adapter)).toBeNull()
		expect(await readNetworkFile(folder({ [NETWORK_FILE]: '{"v":1,"at":5,"metered":true,"roaming":true}' }).adapter)).toEqual({ v: 1, at: 5, metered: true, roaming: true })
		expect(await readNetworkFile(folder({ [NETWORK_FILE]: 'garbage' }).adapter)).toBeNull()
	})
})

describe('the words', () => {
	test('each control says its value', () => {
		expect([sizeLabel('never'), sizeLabel(25_000_000), sizeLabel(7_500_000), sizeLabel('always')]).toEqual(['Never', 'Up to 25 MB', 'Up to 7.5 MB', 'Always'])
		expect([hourLabel(0), hourLabel(500_000_000), hourLabel(1_000_000_000), hourLabel('unlimited')]).toEqual(['None', '500 MB', '1 GB', 'Unlimited'])
		expect([filesLabel(100), filesLabel('never')]).toEqual(['More than 100', 'Never wait'])
	})

	test('the status says what waits, and why', () => {
		expect(waitingText([])).toBeNull()
		expect(waitingText(['size'])).toBe('1 file waits for Wi-Fi (your mobile-data limits).')
		expect(waitingText(['files', 'files', 'hour'])).toBe('3 files wait for Wi-Fi (your mobile-data limits).')
		expect(waitingText(['hour', 'hour'])).toBe("2 files wait until this hour's mobile data for sync has room, or for Wi-Fi.")
	})
})
