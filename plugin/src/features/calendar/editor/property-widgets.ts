/*
	──────────────────────────────
	 The calendar's property types
	──────────────────────────────
	Editors for `Repeat`, `Reminders`, `Repeat Pauses` and `Repeat Changes` in the
	Properties panel, registered like the Image and Location types
	(shared/property-types.ts). `Start` and `End` get no type from Oxidian: whether
	Obsidian's Date & time type can hold a date alone (an all-day event) is still an
	open spike, so their type is left to the person.
	→ The types go to the STANDARD names only (`Repeat`, …). A vault that reads Repeat from another
	  property (Property names) can give that property the type by hand; it is not assigned here, since
	  "once" would then follow every change to the lists.

	→ If Obsidian's internal type registry changes, these properties fall back to
	  Obsidian's text and list editors; the views and reminders read the values, not the types.
*/

import { TFile } from 'obsidian'
import { addMinutes, PROP, propertyNames, readEventIn } from '@oxidian/calendar'
import type OxidianPlugin from '../../../main'
import { mountPropertyEditor } from '../../../shared/property-editors'
import { noteOf } from '../../../shared/property-note'
import { assignPropertyType, redrawPropertiesOfType, registerPropertyWidget, type PropertyWidget, type PropertyWidgetContext } from '../../../shared/property-types'
import { calendarHost } from '../host'
import ListProperty, { type ListEditorHandle, type ListKind } from './ListProperty.svelte'
import RepeatProperty, { type RepeatEditorHandle } from './RepeatProperty.svelte'

/** The types' ids, namespaced so they can't clash with Obsidian's or other plugins'. */
export const CALENDAR_TYPES = {
	repeat: 'oxidian-repeat',
	reminders: 'oxidian-reminders',
	pauses: 'oxidian-pauses',
	changes: 'oxidian-changes'
} as const

/** Which property each type is given once. */
const ASSIGNED: [string, string][] = [
	[PROP.repeat, CALENDAR_TYPES.repeat],
	[PROP.reminders, CALENDAR_TYPES.reminders],
	[PROP.pauses, CALENDAR_TYPES.pauses],
	[PROP.changes, CALENDAR_TYPES.changes]
]

/** The note a property editor shows: where it sits on the page, else the note it was drawn for. */
function noteFor(plugin: OxidianPlugin, containerEl: HTMLElement, context: PropertyWidgetContext): TFile | null {
	const found = noteOf(plugin.app, containerEl)
	if (found) return found
	const file = context.sourcePath ? plugin.app.vault.getAbstractFileByPath(context.sourcePath) : null
	return file instanceof TFile ? file : null
}

/**
 * The event of the note an editor shows, read from Obsidian's cache with the vault's property lists
 * (the Properties panel belongs to no Bases view), or null.
 */
function eventFor(plugin: OxidianPlugin, containerEl: HTMLElement, context: PropertyWidgetContext) {
	const note = noteFor(plugin, containerEl, context)
	const frontmatter = note ? plugin.app.metadataCache.getFileCache(note)?.frontmatter : undefined
	if (!frontmatter || !note) return null
	return readEventIn(frontmatter, note.basename, propertyNames(calendarHost().settings().propertyNames))?.event ?? null
}

/** A list property's value: a list, one string, or nothing. */
const isListValue = (value: unknown) =>
	value === null || value === undefined || typeof value === 'string' || (Array.isArray(value) && value.every((x) => x === null || typeof x === 'string' || typeof x === 'number'))

function repeatWidget(plugin: OxidianPlugin): PropertyWidget {
	return {
		type: CALENDAR_TYPES.repeat,
		name: () => 'Repeat',
		icon: 'lucide-repeat',
		validate: (value) => value === null || value === undefined || typeof value === 'string',
		render(containerEl, value, context) {
			const handle: Partial<RepeatEditorHandle> = {}
			mountPropertyEditor(containerEl, RepeatProperty, {
				value,
				start: () => eventFor(plugin, containerEl, context)?.start ?? null,
				onchange: (text: string | null) => context.onChange(text),
				onblur: () => context.blur(),
				handle
			})
			return {
				type: CALENDAR_TYPES.repeat,
				focus: (mode) => handle.focus?.(mode),
				setValue: (next: unknown) => handle.setValue?.(next)
			}
		}
	}
}

function listWidget(plugin: OxidianPlugin, kind: ListKind, name: string, icon: string): PropertyWidget {
	const type = CALENDAR_TYPES[kind]
	return {
		type,
		name: () => name,
		icon,
		validate: isListValue,
		render(containerEl, value, context) {
			const handle: Partial<ListEditorHandle> = {}
			mountPropertyEditor(containerEl, ListProperty, {
				kind,
				value,
				event: () => {
					const event = eventFor(plugin, containerEl, context)
					if (!event) return null
					const end = event.allDay ? null : addMinutes(event.start, event.startMinutes ?? 0, event.length)
					return { day: event.start, allDay: event.allDay, times: end && event.startMinutes !== null ? { start: event.startMinutes, end: end.minutes } : null }
				},
				onchange: (items: string[]) => context.onChange(items),
				handle
			})
			return {
				type,
				focus: () => handle.focus?.(),
				setValue: (next: unknown) => handle.setValue?.(next)
			}
		}
	}
}

/**
 * @description Registers the four types and gives the calendar's properties their types once
 * (the person's own later choice of type is never overridden).
 */
export function registerCalendarPropertyTypes(plugin: OxidianPlugin): void {
	const widgets = [
		repeatWidget(plugin),
		listWidget(plugin, 'reminders', 'Reminders', 'lucide-bell'),
		listWidget(plugin, 'pauses', 'Repeat pauses', 'lucide-pause'),
		listWidget(plugin, 'changes', 'Repeat changes', 'lucide-calendar-cog')
	]
	for (const widget of widgets) {
		const remove = registerPropertyWidget(plugin.app, widget)
		if (!remove) continue
		plugin.register(() => {
			remove()
			redrawPropertiesOfType(plugin.app, widget.type)
		})
		// Only a type Obsidian knows is given to a property, or the property would show no editor at all.
		for (const [name, type] of ASSIGNED) if (type === widget.type) assignPropertyType(plugin, name, type, plugin.settings.typesSetOnce)
	}
}
