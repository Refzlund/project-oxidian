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

/** See the file note. */
export class ScheduleSidebarState {
	/** The vault's event notes (`ReminderService.notes`). */
	notes = $state.raw<readonly AgendaNote[]>([])
	zone = $state('UTC')
	today = $state<Day>('1970-01-01')
	nowMinutes = $state(0)
	defaultColor = $state('#4a90d9')
	hour12 = $state(false)
	style = $state<DeadlineStyle>('bars')
	/** The selected deadline's note; clicking it again opens the note. */
	selected = $state<string | null>(null)
	/** True after "+N more": Bars list every deadline. */
	allDeadlines = $state(false)

	readonly agenda = $derived(agendaFor(this.notes, this.today, this.nowMinutes, this.zone, SIDEBAR_DAYS, this.defaultColor))
	/** The deadlines Bars show now, and how many are folded away. */
	readonly barDeadlines = $derived(this.allDeadlines ? this.agenda.deadlines : this.agenda.deadlines.slice(0, BARS_SHOWN))
	readonly folded = $derived(this.agenda.deadlines.length - this.barDeadlines.length)
}
