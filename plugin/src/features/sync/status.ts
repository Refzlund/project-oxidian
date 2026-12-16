import { Notice, setIcon } from 'obsidian'
import type OxidianPlugin from '../../main'
import type { SyncState } from './index'

const LABELS: Record<SyncState, { icon: string; text: string }> = {
	off: { icon: 'cloud-off', text: 'Sync is off' },
	idle: { icon: 'cloud', text: 'Synced' },
	syncing: { icon: 'refresh-cw', text: 'Syncing…' },
	offline: { icon: 'cloud-off', text: 'Offline: changes are kept and sent when back online' },
	paused: { icon: 'pause-circle', text: 'Sync paused: see Oxidian settings' },
	incomplete: { icon: 'alert-triangle', text: "Some files couldn't be synced: see Oxidian settings" }
}

/** A status bar item on desktop: an icon, with what it means on hover, and words beside it during a long sync. */
export class SyncStatusBar {
	private el: HTMLElement | null = null
	private iconEl: HTMLElement | null = null
	private textEl: HTMLElement | null = null
	private icon = ''

	constructor(private readonly plugin: OxidianPlugin) {}

	/**
	 * @param detail - What to say on hover instead of the plain label, such as how far a long sync got.
	 * @param beside - Words shown beside the icon (a long sync's count); absent: the icon alone.
	 */
	show(state: SyncState, detail?: string, beside?: string | null): void {
		if (!this.el) {
			this.el = this.plugin.addStatusBarItem()
			this.el.addClass('oxidian-sync-status')
			// Two parts: `setIcon` replaces everything inside the element it's given.
			this.iconEl = this.el.createSpan({ cls: 'oxidian-sync-status-icon' })
			this.textEl = this.el.createSpan({ cls: 'oxidian-sync-status-text' })
		}
		const label = LABELS[state]
		if (this.icon !== label.icon) {
			setIcon(this.iconEl!, label.icon)
			this.icon = label.icon
		}
		const words = beside ?? ''
		this.textEl!.setText(words)
		this.textEl!.toggle(words !== '')
		this.el.setAttribute('aria-label', detail ?? label.text)
		this.el.setAttribute('data-tooltip-position', 'top')
		this.el.toggle(state !== 'off')
	}
}

/** The part of Obsidian's `Notice` a progress notice uses. */
interface OpenNotice {
	setMessage(message: string): unknown
	hide(): void
}

/**
 * On a phone or tablet, which has no status bar: one notice kept open while a big sync runs, its words changed
 * in place as the count moves (never closed and opened again), and closed when the sync ends. Tapped away, it
 * stays away until the next big sync.
 */
export class SyncProgressNotice {
	private notice: OpenNotice | null = null
	private words = ''

	/** @param open - Opens a notice that stays until hidden (Obsidian's, with no timeout); tests replace it. */
	constructor(private readonly open: (words: string) => OpenNotice = (words) => new Notice(words, 0)) {}

	/** @param words - What the notice says now, or null to close it (the sync ended). */
	show(words: string | null): void {
		if (words === null) {
			this.notice?.hide()
			this.notice = null
			return
		}
		if (!this.notice) this.notice = this.open(words)
		else if (words !== this.words) this.notice.setMessage(words)
		this.words = words
	}
}
