/*
	The Schedule sidebar's state: what the sidebar view (schedule-sidebar.ts) feeds in, and the list
	derived from it (agenda.ts), so ScheduleSidebar.svelte only draws.
*/

import type { Day } from '@oxidian/calendar'
import type { DeadlineStyle } from '../../../settings/settings'
import { agendaFor, type AgendaNote } from './agenda'

/** How many days from today the sidebar lists. */
export const SIDEBAR_DAYS = 14

/** How many deadlines Bars show before folding the rest into "+N more". */
export const BARS_SHOWN = 3

/** The source choice for every event note in the Calendar Folders (no calendar view). */
export const EVERY_NOTE = ''

/** A calendar the sidebar can follow: `path.base#View`, and how the picker names it. */
export interface ScheduleSource {
	value: string
	label: string
}

/** See the file note. */
export class ScheduleSidebarState {
	/** The entries of the calendar followed (its view's, with the calendars it brings in). */
	notes = $state.raw<readonly AgendaNote[]>([])
	zone = $state('UTC')
	today = $state<Day>('1970-01-01')
	nowMinutes = $state(0)
	hour12 = $state(false)
	style = $state<DeadlineStyle>('bars')
	/** The calendar followed (`path.base#View`), or `EVERY_NOTE`. */
	source = $state(EVERY_NOTE)
	/** Every calendar view in the vault, for the picker. */
	sources = $state.raw<readonly ScheduleSource[]>([])
	/** Why the chosen calendar isn't shown (gone, or can't be run in this Obsidian); null when it is. */
	problem = $state<string | null>(null)
	/** The selected deadline's note; clicking it again opens the note. */
	selected = $state<string | null>(null)
	/** True after "+N more": Bars list every deadline. */
	allDeadlines = $state(false)

	readonly agenda = $derived(agendaFor(this.notes, this.today, this.nowMinutes, this.zone, SIDEBAR_DAYS))
	/** The deadlines Bars show now, and how many are folded away. */
	readonly barDeadlines = $derived(this.allDeadlines ? this.agenda.deadlines : this.agenda.deadlines.slice(0, BARS_SHOWN))
	readonly folded = $derived(this.agenda.deadlines.length - this.barDeadlines.length)
}
