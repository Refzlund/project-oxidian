import type { PersonNotice } from '@oxidian/protocol'

/**
 * @description What a person's devices show when another device joined as them: with their recovery link
 *   ('recovery-used'), or with a join link someone else (an admin) made for them ('device-joined'). Both say how
 *   to shut the device out, because either could be someone else.
 * @param when - how to show the notice's time (the plugin uses the device's locale)
 */
export function personNoticeText(notice: PersonNotice, when: (at: number) => string = (at) => new Date(at).toLocaleString()): string {
	const { deviceName, at } = notice
	// The server sends `by: ''` when the link's maker no longer exists: read as unknown, like a missing one.
	if (notice.kind === 'device-joined')
		return `Sync: a new device, "${deviceName}", joined as you with a link made by ${notice.by || 'an admin'} (${when(at)}). If you didn't expect it, shut it out in Settings → Oxidian → Sync → People.`
	return `Sync: "${deviceName}" joined as you with your recovery link (${when(at)}). That link no longer works; make a new one in Settings → Oxidian → Sync → Recovery link. If this wasn't you, shut that device out under Settings → Oxidian → Sync → People at once.`
}

/**
 * @description What the person reads when sync started over for this vault folder (`folder-reset`): nothing was
 *   deleted, and what's missing comes down again.
 */
export function startedOverText(reset: { reason: 'other-folder' | 'not-here' | 'emptied'; files: number; kept: number }): string {
	const why =
		reset.reason === 'emptied'
			? `every synced file (${reset.files}) was gone from this folder`
			: "this folder isn't the one this device last synced"
	return `Sync: ${why}. Nothing was deleted; the vault's files come down to this device again.`
}
