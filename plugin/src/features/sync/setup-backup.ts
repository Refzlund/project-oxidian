/*
	──────────────────────────────
	   Setup's copy of localStorage
	──────────────────────────────
	Oxidian's Windows setup program copies Obsidian's localStorage (Chromium's database) to
	`%APPDATA%\obsidian\Local Storage\leveldb-before-oxidian-setup` before it adds the answer that turns on a
	vault's plugins (installer/src/plugin_trust.rs). The copy is only for a database Chromium couldn't open, and
	it holds every vault's localStorage, this device's private key among it, so it goes on the first start that
	shows the database opened whole. Setup also removes a copy 30 days old.

	→ GOTCHA: what shows it is this vault's device record, saved in an EARLIER session, read back at layout-ready,
	  before joining. The start that joins reads back the record it has just saved, which a database Chromium
	  had emptied would hold too, so the call site checks before joining runs.
*/

/** The folder setup copies localStorage to (installer/src/plugin_trust.rs `BACKUP`). */
const BACKUP = 'leveldb-before-oxidian-setup'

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

/** What removing the copy needs: Node's platform and `%APPDATA%`, and a recursive remove (`fs.promises.rm`). */
export interface SetupBackupPorts {
	platform: string
	appData: string | undefined
	rm(path: string, options: { recursive: true; force: true }): Promise<void>
}

/**
 * Removes setup's copy of Obsidian's localStorage, if there is one (no copy is the usual case, and fine).
 *
 * @throws when the folder is there and can't be removed (the caller reports it).
 */
export async function removeSetupBackup(ports: SetupBackupPorts): Promise<void> {
	const folder = setupBackupFolder(ports.platform, ports.appData)
	if (folder) await ports.rm(folder, { recursive: true, force: true })
}

/** The desktop's ports: Node's, through Electron's `require` (call only where `Platform.isDesktopApp`). */
export function desktopPorts(): SetupBackupPorts {
	const fs = (window as unknown as { require(m: string): typeof import('node:fs') }).require('fs')
	return { platform: process.platform, appData: process.env.APPDATA, rm: (path, options) => fs.promises.rm(path, options) }
}
