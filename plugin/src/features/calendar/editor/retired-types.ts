/*
	──────────────────────────────
	 The retired calendar types
	──────────────────────────────
	Oxidian used to add its own property types for `Repeat`, `Reminders`, `Repeat Pauses` and
	`Repeat Changes`. They showed up in Obsidian's type menu for every note in the vault and needed
	Obsidian's internal type registry, so they were dropped (2026-12-12) for Obsidian's own types plus
	the Event card (card/event-card.ts). A vault that still has a property set to one of them is moved
	to Obsidian's matching type on load, or Obsidian would show it with no editor at all.
*/

import type { App } from 'obsidian'
import { retirePropertyType } from '../../../shared/property-types'

/** Each retired type, and Obsidian's type that holds the same value. */
const RETIRED: [string, string][] = [
	['oxidian-repeat', 'text'],
	['oxidian-reminders', 'multitext'],
	['oxidian-pauses', 'multitext'],
	['oxidian-changes', 'multitext']
]

/** Moves the properties still on a retired type to Obsidian's own. Safe to run on every load. */
export function retireCalendarPropertyTypes(app: App): void {
	for (const [retired, replacement] of RETIRED) retirePropertyType(app, retired, replacement)
}
