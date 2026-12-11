/*
	──────────────────────────────
	   Showing a reminder
	──────────────────────────────
	On a computer: a system notification (Windows / macOS), which opens the note
	when clicked. Everywhere: an Obsidian notice with Open and Snooze, since a
	system notification from Obsidian can't carry buttons, and on a phone Obsidian
	can only notify while it is open.
*/

import { Notice, Platform, setIcon } from 'obsidian'
import type { Ring } from './schedule'

/** What a shown reminder's buttons do. */
export interface ReminderActions {
	/** Opens the event's note (and brings Obsidian forward). */
	open: (path: string) => void
	/** Rings it again after the snooze. */
	snooze: (ring: Ring) => void
	/** The snooze's length, for the button's words. */
	snoozeMinutes: () => number
}

/** The window Obsidian runs in, as Electron exposes it on desktop (absent on phones and in tests). */
type ElectronWindowish = { electronWindow?: { show?: () => void; focus?: () => void } }

/** Brings Obsidian's window forward; best effort, since only Electron can raise a window. */
function bringForward() {
	window.focus()
	;(window as unknown as ElectronWindowish).electronWindow?.show?.()
}

/**
 * @description Shows one reminder.
 * @param ring - the reminder, and whether it was missed
 */
export async function showReminder(ring: Ring, actions: ReminderActions): Promise<void> {
	const { reminder, missed } = ring
	const title = missed ? `Missed: ${reminder.title}` : reminder.title
	if (Platform.isDesktopApp) await systemNotification(title, reminder.body, reminder.key, () => {
		bringForward()
		actions.open(reminder.path)
	})
	reminderNotice(ring, title, actions)
}

/** A Windows / macOS notification; nothing when notifications are refused. */
async function systemNotification(title: string, body: string, tag: string, onclick: () => void) {
	if (typeof Notification === 'undefined') return
	try {
		if (Notification.permission === 'default') await Notification.requestPermission()
		if (Notification.permission !== 'granted') return
		const notification = new Notification(title, { body, tag })
		notification.onclick = () => {
			notification.close()
			onclick()
		}
	} catch (error) {
		// RECOVER: the in-app notice below still shows the reminder; the failure is logged for diagnosis.
		console.error('[Oxidian calendar] Could not show a system notification', error)
	}
}

/** The in-app reminder: stays until dismissed, with Open and Snooze. */
function reminderNotice(ring: Ring, title: string, actions: ReminderActions) {
	const fragment = createFragment()
	const box = fragment.createDiv()
	const head = box.createDiv()
	head.style.display = 'flex'
	head.style.alignItems = 'center'
	head.style.gap = '6px'
	setIcon(head.createSpan(), 'lucide-bell')
	head.createEl('strong', { text: title })
	if (ring.reminder.body) box.createDiv({ text: ring.reminder.body })
	const buttons = box.createDiv()
	buttons.style.display = 'flex'
	buttons.style.gap = '8px'
	buttons.style.marginTop = '6px'
	const open = buttons.createEl('button', { text: 'Open', cls: 'mod-cta' })
	const snooze = buttons.createEl('button', { text: `Snooze ${actions.snoozeMinutes()} min` })
	const dismiss = buttons.createEl('button', { text: 'Dismiss' })
	// No timeout: a reminder must not vanish while the person is away from the screen.
	const notice = new Notice(fragment, 0)
	const on = (button: HTMLElement, run: () => void) =>
		button.addEventListener('click', (event) => {
			event.stopPropagation()
			notice.hide()
			run()
		})
	on(open, () => actions.open(ring.reminder.path))
	on(snooze, () => actions.snooze(ring))
	on(dismiss, () => {})
}
