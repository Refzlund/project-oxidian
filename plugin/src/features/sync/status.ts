import { setIcon } from 'obsidian'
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

/** A status bar item on desktop: an icon, with what it means on hover. */
export class SyncStatusBar {
	private el: HTMLElement | null = null
	private icon = ''

	constructor(private readonly plugin: OxidianPlugin) {}

	/** `detail`: what to say on hover instead of the plain label, such as how far a long sync got. */
	show(state: SyncState, detail?: string): void {
		if (!this.el) {
			this.el = this.plugin.addStatusBarItem()
			this.el.addClass('oxidian-sync-status')
		}
		const label = LABELS[state]
		if (this.icon !== label.icon) {
			setIcon(this.el, label.icon)
			this.icon = label.icon
		}
		this.el.setAttribute('aria-label', detail ?? label.text)
		this.el.setAttribute('data-tooltip-position', 'top')
		this.el.toggle(state !== 'off')
	}
}
