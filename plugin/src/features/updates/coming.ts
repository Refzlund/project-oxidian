import { bringsUpdates, firstCount, type SyncStand } from '../sync/stand'

/** Who this device's person is, and what they chose. */
interface Whose {
	/** "Update Oxidian automatically" is on. */
	auto: boolean
	/** They are an admin of the vault; null: the server hasn't said. */
	admin: boolean | null
}

/**
 * @description Whether this device installs a newer version by itself: where sync can't bring one (it doesn't run here, or its server
 *   turned this device away), and on admins' devices, which put it in the vault for all the others.
 */
export const installsByItself = (stand: SyncStand, admin: boolean | null): boolean => !bringsUpdates(stand) || admin === true

/**
 * @description How a newer version that isn't on this device gets here, what it waits for, and that it needn't: never that sync brings
 *   it where sync doesn't run.
 */
export function comingText(stand: SyncStand, { auto, admin }: Whose): string {
	const now = 'To have it on this device now, press Update now.'
	if (installsByItself(stand, admin)) return auto ? `This device installs it by itself within 6 hours, while Obsidian is open. ${now}` : `Automatic updates are off. ${now}`
	switch (stand.kind) {
		case 'first':
			return `It comes through sync, which is still bringing the vault to this device for the first time${firstCount(stand)}. ${now}`
		case 'unreachable':
		case 'waits':
			return `It comes through sync, but your server gives no answer now. ${now}`
		case 'starting':
			return `It comes through sync, which is still starting. ${now}`
		case 'installing':
			return `It comes through sync, which starts here once this vault is installed. ${now}`
		default:
			return `It comes through sync once a device of one of your vault's admins has installed it. ${now}`
	}
}
