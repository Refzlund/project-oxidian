/*
	──────────────────────────────
	   The Schedule in the sidebar
	──────────────────────────────
	A right-sidebar view listing the vault's deadlines and coming days (ScheduleSidebar.svelte), opened
	by the "Schedule" toolbar button of a month or week view, or the "Open schedule in sidebar" command.

	→ It reads the vault's event notes from the reminder service (the Calendar Folders, the vault's
	  property lists), not from any base, so it shows the same whatever calendar is open.
	→ The clock ticks each minute; the notes are taken again whenever the reminder service reads them.
*/

import { fromInstant } from '@oxidian/calendar'
import { getLanguage, ItemView, Keymap, TFile, type App, type WorkspaceLeaf } from 'obsidian'
import { mount, unmount } from 'svelte'
import type OxidianPlugin from '../../../main'
import { deviceZone } from '../editor/calendar-host'
import { uses12Hour } from '../editor/clock'
import { calendarHost } from '../host'
import { reminderService } from '../reminders'
import ScheduleSidebar from './ScheduleSidebar.svelte'
import { ScheduleSidebarState } from './schedule-sidebar.svelte'

export const SCHEDULE_SIDEBAR_TYPE = 'oxidian-calendar-schedule-sidebar'

/** See the file note. */
class ScheduleSidebarView extends ItemView {
	#state = new ScheduleSidebarState()
	#mounted: ReturnType<typeof mount> | null = null
	#stop: (() => void) | null = null

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: OxidianPlugin
	) {
		super(leaf)
	}

	getViewType() {
		return SCHEDULE_SIDEBAR_TYPE
	}

	getDisplayText() {
		return 'Schedule'
	}

	getIcon() {
		return 'calendar-clock'
	}

	async onOpen() {
		this.contentEl.empty()
		this.#mounted = mount(ScheduleSidebar, {
			target: this.contentEl,
			props: { state: this.#state, open: (path, e) => openPath(this.app, path, e) }
		})
		this.#refresh()
		this.#stop = reminderService()?.onNotesChange(() => this.#refresh()) ?? null
		this.registerInterval(window.setInterval(() => this.#tick(), 60_000))
		this.register(this.plugin.settings.onChange(() => this.#refresh()))
	}

	async onClose() {
		this.#stop?.()
		this.#stop = null
		if (this.#mounted) void unmount(this.#mounted)
		this.#mounted = null
	}

	/** Takes the notes, the settings and the time again. */
	#refresh() {
		const state = this.#state
		state.notes = reminderService()?.notes() ?? []
		state.defaultColor = calendarHost().settings().defaultColor
		const calendar = this.plugin.settings.data.calendar
		state.hour12 = uses12Hour(calendar.clock, getLanguage())
		state.style = calendar.deadlineStyle
		this.#tick()
	}

	/** Moves the clock on; the list follows through its derived state. */
	#tick() {
		const zone = deviceZone()
		const now = fromInstant(Date.now(), zone)
		this.#state.zone = zone
		this.#state.today = now.day
		this.#state.nowMinutes = now.minutes
	}
}

/** Opens a note by its path, in a new tab on a modifier click. */
function openPath(app: App, path: string, e: MouseEvent | KeyboardEvent): void {
	const file = app.vault.getAbstractFileByPath(path)
	if (file instanceof TFile) void app.workspace.getLeaf(Keymap.isModEvent(e)).openFile(file)
}

/**
 * @description Shows the Schedule in the right sidebar, opening it there when it isn't open yet.
 * @param app - the app
 */
export async function openScheduleSidebar(app: App): Promise<void> {
	const { workspace } = app
	let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(SCHEDULE_SIDEBAR_TYPE)[0] ?? null
	if (!leaf) {
		leaf = workspace.getRightLeaf(false)
		if (!leaf) return
		await leaf.setViewState({ type: SCHEDULE_SIDEBAR_TYPE, active: true })
	}
	await workspace.revealLeaf(leaf)
}

/** Registers the sidebar view and its command. */
export function registerScheduleSidebar(plugin: OxidianPlugin): void {
	plugin.registerView(SCHEDULE_SIDEBAR_TYPE, (leaf) => new ScheduleSidebarView(leaf, plugin))
	plugin.addCommand({
		id: 'open-schedule-sidebar',
		name: 'Open schedule in sidebar',
		callback: () => void openScheduleSidebar(plugin.app)
	})
}
