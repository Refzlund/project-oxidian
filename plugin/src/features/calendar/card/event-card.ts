/*
	──────────────────────────────
	       The Event card
	──────────────────────────────
	Puts an Event card (EventCard.svelte) at the top of the Properties of every open event note: a
	note in the calendar's folders with a readable `Start`. The properties stay Obsidian's own types;
	the card only reads them, and its click opens the calendar's editor.

	→ KEY: the card lives INSIDE the note's Properties box (`MarkdownView.metadataEditor.containerEl`),
	  before its "Properties" heading. Obsidian keeps one such box per note tab and MOVES it between
	  editing and reading view (`showEditor` / `showPreview` in Obsidian 1.15's app.js), so the card
	  follows it into both modes with nothing to redo, and it stays visible when Properties are folded
	  (folding hides only `.metadata-content`).
	→ GOTCHA: `metadataEditor` is not in Obsidian's public API. Without it no card is drawn and the note
	  still has its properties and the "Edit event" command; nothing else depends on the card.
	→ Obsidian's "Properties in document: Hidden" hides the box, and the card with it, as asked.
*/

import { MarkdownView, moment, type TFile } from 'obsidian'
import { mount, unmount } from 'svelte'
import { doneValueFor, noteKey, PROP, propertyNames } from '@oxidian/calendar'
import type OxidianPlugin from '../../../main'
import { inFolders } from '../editor/calendars-note'
import { firstOccurrence } from '../editor/occurrence'
import { uses12Hour } from '../editor/clock'
import { readEntry } from '../entry'
import type { CalendarEntry, CalendarHost } from '../host'
import { placeOfEvent, showOnMap } from '../views/map-link'
import { cardSummary, overdueBanner } from './card-summary'
import { patchNote, reportFailure } from '../editor/apply'
import { undoNotice } from '../editor/history'
import EventCard from './EventCard.svelte'

/** A card drawn into one Properties box. */
interface Drawn {
	el: HTMLElement
	component: ReturnType<typeof mount>
	/** What it was drawn from, to skip redrawing an unchanged card. */
	key: string
}

/**
 * @description Draws Event cards in the open event notes and keeps them current, until the plugin unloads.
 * @param host - the calendar host, for its settings and its editor
 */
export function registerEventCards(plugin: OxidianPlugin, host: CalendarHost): void {
	const { app } = plugin
	const drawn = new Map<HTMLElement, Drawn>()

	const remove = (box: HTMLElement) => {
		const card = drawn.get(box)
		if (!card) return
		void unmount(card.component)
		card.el.remove()
		drawn.delete(box)
	}

	/** The card a note's box should show, or null (not an event note). */
	const entryOf = (file: TFile | null): CalendarEntry | null => {
		if (!file || file.extension !== 'md') return null
		const settings = host.settings()
		// The calendar's folders, as reminders use (the New Events Folder may be the vault root).
		if (!inFolders(file.path, settings.folders)) return null
		const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter
		return frontmatter ? readEntry(file, frontmatter, propertyNames(settings.propertyNames)) : null
	}

	const draw = (view: MarkdownView) => {
		const box = (view as unknown as { metadataEditor?: { containerEl?: HTMLElement } }).metadataEditor?.containerEl
		if (!(box instanceof HTMLElement)) return
		const entry = entryOf(view.file)
		if (!entry) {
			remove(box)
			return
		}

		const settings = host.settings()
		const hour12 = uses12Hour(plugin.settings.data.calendar?.clock ?? 'auto', moment.locale())
		const problems = [...new Set(entry.event.problems.map((p) => noteKey(p.prop, entry.keys, entry.names)))]
		const summary = cardSummary(entry.event, app.metadataCache.getFileCache(entry.file)?.frontmatter ?? {}, settings, host.zone(), hour12, problems)
		const place = placeOfEvent(plugin, entry.file, entry.keys.location)
		const overdue = overdueBanner(entry.event, Date.now(), host.zone())
		const key = JSON.stringify([entry.file.path, summary, place?.label ?? null, !!place?.place, overdue])

		const old = drawn.get(box)
		if (old && old.key === key && old.el.parentElement === box) return
		remove(box)

		const el = createDiv({ cls: 'oxc-card-host' })
		// Before the "Properties" heading, so it stays in sight when Properties are folded.
		const heading = box.querySelector(':scope > .metadata-properties-heading')
		box.insertBefore(el, heading)
		const file = entry.file
		const component = mount(EventCard, {
			target: el,
			props: {
				summary,
				place,
				// At its first time, read fresh when clicked: the editor then treats a repeating event as the calendar
				// does (a new time moves the weekdays with it). Opening it with no occurrence wrote a new Start alone.
				onedit: () => {
					const fresh = entryOf(file)
					if (fresh) host.editEvent(fresh, firstOccurrence(fresh.event, host.zone()))
				},
				onmap: (where) => void showOnMap(plugin, where),
				overdue,
				// Written where the note keeps it (`Done`, or the property its lists name, such as `Status`).
				ondone: () => void markDone(file)
			}
		})
		drawn.set(box, { el, component, key })
	}

	/** Marks a deadline note done, with an Undo notice; a failed write is reported. */
	const markDone = async (file: TFile) => {
		const fresh = entryOf(file)
		if (!fresh) return
		// A vault that reads done from another property (a `Status`) gets the word there, not a tick.
		const textual = fresh.names.done[0].toLowerCase() !== PROP.done.toLowerCase()
		const undo = await reportFailure('mark it done', () =>
			patchNote(app, file, { set: {}, remove: [], add: {}, drop: {} }, fresh.names, (properties) => {
				properties[PROP.done] = doneValueFor(properties[PROP.done], textual)
			})
		)
		if (undo) undoNotice(`Marked ${fresh.event.title.trim() || '(No title)'} done.`, undo)
	}

	const drawAll = () => {
		const boxes = new Set<HTMLElement>()
		app.workspace.iterateAllLeaves((leaf) => {
			if (!(leaf.view instanceof MarkdownView)) return
			draw(leaf.view)
			const box = (leaf.view as unknown as { metadataEditor?: { containerEl?: HTMLElement } }).metadataEditor?.containerEl
			if (box) boxes.add(box)
		})
		// Tabs that closed since.
		for (const box of [...drawn.keys()]) if (!boxes.has(box)) remove(box)
	}

	// Many changes arrive together (a save touches the cache, the layout and the settings): draw once after them.
	let queued = 0
	const queue = () => {
		if (queued) return
		queued = window.setTimeout(() => {
			queued = 0
			drawAll()
		}, 50)
	}

	app.workspace.onLayoutReady(queue)
	plugin.registerEvent(app.workspace.on('layout-change', queue))
	plugin.registerEvent(app.workspace.on('file-open', queue))
	plugin.registerEvent(app.metadataCache.on('changed', queue))
	plugin.registerEvent(app.vault.on('rename', queue))
	plugin.register(host.onSettingsChange(queue))
	plugin.register(() => {
		window.clearTimeout(queued)
		for (const box of [...drawn.keys()]) remove(box)
	})
}
