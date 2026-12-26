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
 *   it where sync doesn't run, nor that it is on its way before a device of an admin's has it.
 */
export function comingText(stand: SyncStand, { auto, admin }: Whose): string {
	const now = 'To have it on this device now, press Update now.'
	if (installsByItself(stand, admin)) {
		if (!auto) return `Automatic updates are off. ${now}`
		// (By itself, it waits for its turn behind all that sync has to do: `SyncEngine.changeOwnCode`.)
		if (stand.kind === 'first') return `This device installs it by itself, but not before the whole vault is here${firstCount(stand)}. ${now}`
		return `This device installs it by itself within 6 hours, while Obsidian is open. ${now}`
	}
	const through = "It comes through sync once a device of one of your vault's admins has installed it"
	switch (stand.kind) {
		case 'first':
			return `${through}, and sync is still bringing the vault to this device for the first time${firstCount(stand)}. ${now}`
		case 'unreachable':
		case 'waits':
			return `${through}, but your server gives no answer now. ${now}`
		case 'starting':
			return `${through}, and sync is still starting on this device. ${now}`
		case 'installing':
			return `${through}, and sync starts here once this vault is installed. ${now}`
		default:
			return `${through}. ${now}`
	}
}
