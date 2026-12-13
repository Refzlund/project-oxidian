import type { App, TFile } from 'obsidian'

/** Obsidian's trash setting (internal: `system`, `local` or `none`); `system` when it can't be read. */
export function trashOption(app: Pick<App, 'vault'>): string {
	const vault = app.vault as unknown as { getConfig?(key: string): unknown }
	const value = vault.getConfig?.('trashOption')
	return typeof value === 'string' ? value : 'system'
}

/**
 * Moves a file Oxidian retires to the trash: the system trash when Obsidian uses it, the vault's `.trash`
 * otherwise. Never deleted outright, whatever the trash setting: the person asked for a tool's result or an
 * annotation's change, not for a file to be destroyed (`fileManager.trashFile` would honour "delete
 * permanently").
 */
export async function moveToTrash(app: Pick<App, 'vault'>, file: TFile): Promise<void> {
	await app.vault.trash(file, trashOption(app) === 'system')
}
