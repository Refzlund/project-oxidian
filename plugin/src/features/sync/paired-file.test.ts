import { describe, expect, test } from 'bun:test'
import { PAIRED_FILE } from '@oxidian/protocol'
import { pairedFileText, removePairedFile, writePairedFile, type PairedFileAdapter } from './paired-file'

const device = { server: 'https://sync.example.com', vault: 'family', personId: 'p-basia', deviceId: 'd-phone' }

/** A vault folder in memory, counting writes. */
function folder(files: Record<string, string> = {}) {
	const made = new Set<string>()
	let writes = 0
	const adapter: PairedFileAdapter = {
		exists: async (p) => p in files || made.has(p),
		read: async (p) => files[p] ?? '',
		write: async (p, data) => {
			writes++
			files[p] = data
		},
		mkdir: async (p) => void made.add(p),
		remove: async (p) => void delete files[p]
	}
	return { adapter, files, made, writes: () => writes }
}

describe("the phone app's marker of this folder's pairing", () => {
	test('names the server, the vault and the person, and nothing else (no device id, no key)', () => {
		expect(JSON.parse(pairedFileText(device))).toEqual({ server: 'https://sync.example.com', vault: 'family', person: 'p-basia' })
		expect(pairedFileText(device)).not.toContain('d-phone')
	})

	test('is written into .oxidian, making the folder when needed', async () => {
		const f = folder()
		await writePairedFile(f.adapter, device)
		expect(f.made.has('.oxidian')).toBe(true)
		expect(JSON.parse(f.files[PAIRED_FILE]!).vault).toBe('family')
	})

	test('is not written again when it already says the same', async () => {
		const f = folder({ '.oxidian': '', [PAIRED_FILE]: pairedFileText(device) })
		await writePairedFile(f.adapter, device)
		expect(f.writes()).toBe(0)
		// Another pairing in the same folder is written over.
		await writePairedFile(f.adapter, { ...device, vault: 'work' })
		expect(JSON.parse(f.files[PAIRED_FILE]!).vault).toBe('work')
	})

	test('is removed when the device stops syncing the folder, and removing twice is fine', async () => {
		const f = folder({ [PAIRED_FILE]: pairedFileText(device) })
		await removePairedFile(f.adapter)
		expect(PAIRED_FILE in f.files).toBe(false)
		await removePairedFile(f.adapter)
	})
})
