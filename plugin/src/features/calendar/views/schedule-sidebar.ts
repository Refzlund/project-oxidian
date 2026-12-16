/*
	──────────────────────────────
	   The Schedule in the sidebar
	──────────────────────────────
	A right-sidebar view listing deadlines and the coming days (ScheduleSidebar.svelte), opened by the
	"Schedule" toolbar button of a month or week view, or the "Open schedule in sidebar" command.

	→ KEY: it follows the calendar picked at its top (plugin setting `scheduleSource`): that base's view
	  is run unseen (view-runner.ts) WITH the calendars it brings in, so its filters, its own repeating
	  ("Repeat every entry") and its brought-in calendars all apply, and each entry has the colour that
	  calendar gives it. With nothing picked it lists every event note in the Calendar Folders, read by
	  the reminder service.
	→ The clock ticks each minute; a followed view hands over new entries whenever Bases reads them.
*/

import { colorOf, fromInstant } from '@oxidian/calendar'
import { getLanguage, ItemView, Keymap, TFile, type App, type WorkspaceLeaf } from 'obsidian'
import { mount, unmount } from 'svelte'
import type OxidianPlugin from '../../../main'
import { deviceZone } from '../editor/calendar-host'
import { uses12Hour } from '../editor/clock'
import { calendarHost } from '../host'
import { reminderService } from '../reminders'
import { baseCatalog } from './base-catalog'
import { eventColor } from './occurrences'
import { readIncludeText } from './options'
import ScheduleSidebar from './ScheduleSidebar.svelte'
import { EVERY_NOTE, ScheduleSidebarState } from './schedule-sidebar.svelte'
import { canRunViews, runViewUnseen } from './view-runner'

export const SCHEDULE_SIDEBAR_TYPE = 'oxidian-calendar-schedule-sidebar'

/** See the file note. */
class ScheduleSidebarView extends ItemView {
	#state = new ScheduleSidebarState()
	#mounted: ReturnType<typeof mount> | null = null
	/** Stops what's feeding the list now (a running view, or the reminder service's subscription). */
	#stopFeed: (() => void) | null = null
	/** The source being fed now, to restart only when it changes. */
	#feeding: string | null = null
	/** The current view run's token (see `#feed`). */
	#run: object | null = null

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
			props: { state: this.#state, open: (path, e) => openPath(this.app, path, e), follow: (source) => this.#follow(source) }
		})
		this.#refresh()
		const catalog = baseCatalog()
		if (catalog) this.register(catalog.onChange(() => this.#readSources()))
		this.registerInterval(window.setInterval(() => this.#tick(), 60_000))
		this.register(this.plugin.settings.onChange(() => this.#refresh()))
		// A followed view re-reads the Calendars note itself; only "Every event note" must take it again.
		this.register(calendarHost().onSettingsChange(() => this.#refresh(this.#feeding === EVERY_NOTE)))
	}

	async onClose() {
		this.#stopFeed?.()
		this.#stopFeed = null
		this.#feeding = null
		if (this.#mounted) void unmount(this.#mounted)
		this.#mounted = null
	}

	/** Saves the picked calendar; the settings change then restarts the feed. */
	#follow(source: string) {
		this.plugin.settings.data.calendar.scheduleSource = source
		this.plugin.settings.changed()
	}

	/**
	 * Takes the settings and the time again, and (re)starts the feed when the source changed.
	 * @param force - restart the feed even for the same source (the Calendars note changed the colours)
	 */
	#refresh(force = false) {
		const state = this.#state
		const calendar = this.plugin.settings.data.calendar
		state.hour12 = uses12Hour(calendar.clock, getLanguage())
		state.style = calendar.deadlineStyle
		state.source = calendar.scheduleSource
		this.#readSources()
		this.#tick()
		if (force || this.#feeding !== calendar.scheduleSource) this.#feed(calendar.scheduleSource)
	}

	#readSources() {
		this.#state.sources = (baseCatalog()?.all() ?? []).map(({ base, view }) => ({
			value: `${base}#${view}`,
			label: `${base.replace(/^.*\//, '').replace(/\.base$/, '')} › ${view}`
		}))
	}

	/** Starts feeding the list from `source`, stopping the previous feed. */
	#feed(source: string) {
		const state = this.#state
		this.#stopFeed?.()
		this.#stopFeed = null
		this.#feeding = source
		this.#run = null
		state.notes = []
		state.problem = null

		// The same `path.base#View` text "Bring in calendars" stores.
		const parts = source === EVERY_NOTE ? null : readIncludeText(source)
		if (!parts) {
			const service = reminderService()
			const take = () => {
				const defaultColor = calendarHost().settings().defaultColor
				state.notes = (service?.notes() ?? []).map(({ path, ...event }) => ({ path, event: { ...event }, color: colorOf(event.color, null, defaultColor) }))
			}
			take()
			this.#stopFeed = service?.onNotesChange(take) ?? null
			return
		}

		const known = baseCatalog()?.all()
		if (known && known.length && !known.some((v) => v.base === parts.base && v.view === parts.view)) {
			state.problem = `${parts.base} has no calendar view called “${parts.view}” any more. Pick another calendar.`
			return
		}
		if (!canRunViews(this.app)) {
			state.problem = "This version of Obsidian can't run a calendar out of sight, so the sidebar can't follow one. Pick “Every event note”."
			return
		}
		// A token per run: switching A → B → A must not take the first A's late entries.
		const run = {}
		this.#run = run
		const stop = runViewUnseen(
			this.app,
			this,
			parts.base,
			parts.view,
			(entries) => {
				if (this.#run !== run) return
				const settings = calendarHost().settings()
				state.notes = entries.map((entry) => ({ path: entry.file.path, event: entry.event, color: eventColor(settings, entry) }))
			},
			true
		)
		if (stop) this.#stopFeed = stop
		else state.problem = `Couldn't show ${parts.base} › ${parts.view}. Pick another calendar.`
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
