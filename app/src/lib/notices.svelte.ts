/*
	Short messages at the bottom of the screen ("Saved", "Waiting to send", "Deleted · Undo").
	One at a time; a new one replaces the old.
*/

import type { CommandResult } from './native/contract'

/** A message, with an optional action button. */
export interface Notice {
	id: number
	text: string
	/** `error` notices stay until dismissed. */
	tone: 'info' | 'error'
	action?: { label: string; run: () => void }
}

/** The notice on screen. */
class Notices {
	current = $state<Notice | null>(null)
	#next = 1
	#timer: ReturnType<typeof setTimeout> | undefined

	/** Shows a notice; info notices go away after a few seconds. */
	show(text: string, options: { tone?: Notice['tone']; action?: Notice['action'] } = {}) {
		clearTimeout(this.#timer)
		const notice: Notice = { id: this.#next++, text, tone: options.tone ?? 'info', action: options.action }
		this.current = notice
		if (notice.tone === 'info') this.#timer = setTimeout(() => this.dismiss(notice.id), options.action ? 6000 : 3000)
	}

	/** Hides the notice `id` (or whatever shows). */
	dismiss(id?: number) {
		if (id === undefined || this.current?.id === id) this.current = null
	}
}

export const notices = new Notices()

/** Plain words for a refused command's error code. */
export function commandErrorText(error: string): string {
	switch (error) {
		case 'not-found':
			return 'That note isn’t available any more. It may have been deleted, or moved outside the folders this phone can see.'
		case 'conflict':
			return 'That changed on another device. Look again and retry.'
		case 'exists':
		case 'path-taken':
			return 'A note with that name already exists.'
		case 'too-large':
			return 'This day is full: its handwriting is over 256 KB.'
		case 'offline':
			return 'You’re offline. The change waits and is sent when you’re back online.'
		case 'unauthorized':
		case 'revoked':
			return 'This phone isn’t paired any more. Pair it again from Obsidian.'
		default:
			return `The change wasn’t made (${error}).`
	}
}

/** Shows the right notice after a command: "Saved", "Waiting to send", or the error. */
export function reportResult(result: CommandResult, saved = 'Saved'): boolean {
	if (result.ok) {
		notices.show(result.queued ? 'Saved on this phone. It’s sent when you’re back online.' : saved)
		return true
	}
	notices.show(commandErrorText(result.error), { tone: 'error' })
	return false
}
