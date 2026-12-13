import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { promises } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeSetupBackup, setupBackupFolder } from './setup-backup'

test("setup's copy is under Obsidian's localStorage on Windows only", () => {
	expect(setupBackupFolder('win32', 'C:\\Users\\a\\AppData\\Roaming')).toBe('C:\\Users\\a\\AppData\\Roaming\\obsidian\\Local Storage\\leveldb-before-oxidian-setup')
	expect(setupBackupFolder('darwin', '/Users/a')).toBeNull()
	expect(setupBackupFolder('win32', undefined)).toBeNull()
	expect(setupBackupFolder('win32', '')).toBeNull()
})

test("removing setup's copy takes the copy and nothing beside it, and a missing copy is fine", async () => {
	const appData = mkdtempSync(join(tmpdir(), 'oxidian-setup-backup-'))
	try {
		const storage = join(appData, 'obsidian', 'Local Storage')
		mkdirSync(join(storage, 'leveldb-before-oxidian-setup'), { recursive: true })
		writeFileSync(join(storage, 'leveldb-before-oxidian-setup', 'CURRENT'), 'MANIFEST-000001\n')
		mkdirSync(join(storage, 'leveldb'))
		writeFileSync(join(storage, 'leveldb', 'CURRENT'), 'MANIFEST-000001\n')
		const ports = { platform: 'win32', appData, rm: (path: string, options: { recursive: true; force: true }) => promises.rm(path, options) }

		await removeSetupBackup(ports)
		expect(existsSync(join(storage, 'leveldb-before-oxidian-setup'))).toBe(false)
		expect(existsSync(join(storage, 'leveldb', 'CURRENT'))).toBe(true)
		await removeSetupBackup(ports)
	} finally {
		rmSync(appData, { recursive: true })
	}
})

test('nothing is removed where setup never runs', async () => {
	const removed: string[] = []
	await removeSetupBackup({ platform: 'linux', appData: '/home/a', rm: async (path) => void removed.push(path) })
	await removeSetupBackup({ platform: 'win32', appData: undefined, rm: async (path) => void removed.push(path) })
	expect(removed).toEqual([])
})
