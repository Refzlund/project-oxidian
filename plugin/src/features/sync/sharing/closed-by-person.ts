import type { Notice } from 'obsidian'

/**
 * @description Tells when a person closes a notice that stays until then: by a click, a swipe on a phone, or as the phone's own notice.
 *   Obsidian calls the notice's `hide` for each of them (read in 1.16.2), and not when it's quit with the notice standing.
 * → GOTCHA: it does call it on a phone or tablet when an extra window goes away with the notice in it. That window says so first: a
 *   listener that captures comes before Obsidian's own.
 * @returns takes the notice down without that counting as the person's, as when Oxidian is reloaded with the notice standing
 */
export function closedByPerson(notice: Notice, then: () => void): () => void {
	let isWindowGoing = false
	notice.containerEl.ownerDocument.defaultView?.addEventListener('pagehide', () => (isWindowGoing = true), { capture: true, once: true })
	const hide = notice.hide.bind(notice)
	notice.hide = () => {
		if (!isWindowGoing) then()
		hide()
	}
	return hide
}
