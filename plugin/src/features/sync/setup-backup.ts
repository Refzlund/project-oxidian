/*
	──────────────────────────────
	   Setup's copy of localStorage
	──────────────────────────────
	Oxidian's Windows setup program copies Obsidian's localStorage (Chromium's database) to
	`%APPDATA%\obsidian\Local Storage\leveldb-before-oxidian-setup` before it adds the answer that turns on a
	vault's plugins (installer/src/plugin_trust.rs). The copy is only for a database Chromium couldn't open and
	emptied, and it holds every vault's localStorage, this device's private key among it, so it goes once a start
	shows the database survived. Setup also removes a copy 30 days old.

	→ KEY: what shows it is setup's own item, `oxidian-setup-backup`, written in the SAME batch as the answer:
	  read back at a start, that batch survived, so the database wasn't emptied. Then the copy goes, then the item.
	  No item and the copy stays (setup removes it at 30 days).
	→ GOTCHA: nothing Oxidian saves itself proves it. Setup's vault joins by itself on its first start, so after a
	  database Chromium emptied, the device record saved then is there at the next start all the same.
	→ GOTCHA: installer/src/plugin_trust.rs has `BACKUP` and `MARKER` too; its test `the_names_are_the_plugins`
	  reads them from this file, so keep each as one `const NAME = '…'` line.
*/

/** The folder setup copies localStorage to. */
const BACKUP = 'leveldb-before-oxidian-setup'

/** The localStorage item setup writes with the answer when it made the copy (not per vault: one copy for all). */
const MARKER = 'oxidian-setup-backup'

/**
 * Where setup puts its copy.
 *
 * @param platform - Node's `process.platform`.
 * @param appData - `%APPDATA%`.
 * @returns the folder, or null where setup doesn't run (not Windows, or no `%APPDATA%`).
 */
export function setupBackupFolder(platform: string, appData: string | undefined): string | null {
	if (platform !== 'win32' || !appData) return null
	return `${appData}\\obsidian\\Local Storage\\${BACKUP}`
}

/**
 * What removing the copy needs: Node's platform and `%APPDATA%`, Obsidian's localStorage (the window's own, not
 * the per-vault `app.loadLocalStorage`: setup's item has no vault in its name), and a recursive remove.
 */
export interface SetupBackupPorts {
	platform: string
	appData: string | undefined
	storage: Pick<Storage, 'getItem' | 'removeItem'>
	rm(path: string, options: { recursive: true; force: true }): Promise<void>
}

/**
 * Removes setup's copy of Obsidian's localStorage once setup's own item reads back, then the item; without the
 * item it leaves everything (the usual case: setup never ran, or removed nothing yet to prove).
 *
 * @throws when the copy is there and can't be removed; the item then stays, so the next start tries again.
 */
export async function removeSetupBackup(ports: SetupBackupPorts): Promise<void> {
	if (ports.storage.getItem(MARKER) === null) return
	const folder = setupBackupFolder(ports.platform, ports.appData)
	if (!folder) return
	await ports.rm(folder, { recursive: true, force: true })
	ports.storage.removeItem(MARKER)
}

/**
 * The desktop's ports: Node's, through Electron's `require` (call only where `Platform.isDesktopApp`).
 * → GOTCHA: `require` is looked up only when a copy is actually removed, inside the returned promise, so building the
 *   ports never throws (the load check's stand-in Obsidian has no `require`, and a throw once stopped sync starting).
 */
export function desktopPorts(): SetupBackupPorts {
	const fs = () => (window as unknown as { require(m: string): typeof import('node:fs') }).require('fs')
	return {
		platform: process.platform,
		appData: process.env.APPDATA,
		storage: window.localStorage,
		rm: async (path, options) => fs().promises.rm(path, options)
	}
}
