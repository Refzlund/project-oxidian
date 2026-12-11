import type { HeldFile } from '@oxidian/sync-client'

/** Why one of your files isn't shared yet, in a sentence. */
export function describeHeld(f: HeldFile): string {
	if (f.reason === 'waiting') {
		return `New, and waiting for the edits made on ${f.device} to arrive (a note there may embed it). Until then nobody else gets it. If that device is lost or can't connect, share it now.`
	}
	return "Someone else's change would share it more widely, so it stays as it was until you share it as it is now."
}

/** What "Share now" warns before going ahead, or null when there's nothing to warn about. */
export function shareWarning(f: HeldFile): string | null {
	if (!f.embedded) return 'The note that embeds this never arrived. It will follow your rules, and with none it is shared with everyone.'
	return null
}
