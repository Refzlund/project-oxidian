/*
	──────────────────────────────
	   The calendar's toolbar buttons
	──────────────────────────────
	Puts "Style" and "Reminders" buttons in the Bases toolbar of a calendar view, after Filter, each
	opening its panel under it as Filter opens its own: StylePanel.svelte and RemindersPanel.svelte.
	Month and week views also get "Schedule", which opens the Schedule in the right sidebar.

	→ GOTCHA: Bases has no public way to add a toolbar button. The buttons copy the markup of Bases' own
	  (Obsidian 1.15.1 app.js: a `.bases-toolbar-item` holding a `.text-icon-button` with a
	  `.text-button-icon` and a `.text-button-label`) so they look and line up the same. If the toolbar
	  isn't found, there are no buttons; saved styles and reminder rules still apply.
	→ The toolbar belongs to the base, not to the view: the buttons are added when a calendar view loads
	  and removed when it unloads (another view chosen, the tab closed).
	→ Each panel edits a copy and saves it a moment after the last change (each save rewrites the base);
	  closing the panel saves at once.
*/

import { setIcon, type App, type Component } from 'obsidian'
import { mount, unmount, type Component as Svelte, type ComponentProps } from 'svelte'
import { ignoreHeldEnter } from '../../../shared/held-enter'
import { FLAG_FONT } from './flag-font'
import RemindersPanel from './RemindersPanel.svelte'
import StylePanel from './StylePanel.svelte'
import type { ReminderRule, StyleRule } from '@oxidian/calendar'

/** What the buttons need from their calendar view. */
export interface ToolbarHost {
	app: App
	/** The properties a condition can compare, with their names as Bases shows them. */
	properties(): { id: string; name: string }[]
	styleRules(): StyleRule[]
	saveStyleRules(rules: StyleRule[]): void
	reminderRules(): ReminderRule[]
	saveReminderRules(rules: ReminderRule[]): void
	/** Whether the view writes times 12-hour. */
	hour12(): boolean
	/** Whether the view's reminder rules can ring (it is in a `.base` file, not a note's code block). */
	rulesRing(): boolean
	/** Opens the Schedule in the right sidebar; absent where the view is a schedule itself (no button). */
	openSchedule?: () => void
}

/** How long typing in a panel may pause before it is saved (each save rewrites the base). */
const SAVE_AFTER_MS = 300

/** What a panel's content is: mounted into the panel element; `close` saves what is pending. */
type PanelContent = (panel: HTMLElement) => { close(): void }

/**
 * @description Adds the Style and Reminders buttons to the toolbar above `viewEl`, for as long as `owner`
 * is loaded.
 * @param owner - the calendar view; the buttons and any open panel go when it unloads
 * @param viewEl - the view's own element (Bases' `.bases-view`), whose base header holds the toolbar
 */
export function addToolbarButtons(owner: Component, viewEl: HTMLElement, host: ToolbarHost): void {
	const toolbar = viewEl.parentElement?.querySelector(':scope > .bases-header .bases-toolbar')
	if (!toolbar) return
	const style = addButton(owner, toolbar, toolbar.querySelector(':scope .bases-toolbar-filter-menu'), 'lucide-paintbrush', 'Style', (panel) =>
		mountSaving<StyleRule[], ComponentProps<typeof StylePanel>>(panel, StylePanel, (onchange) => ({ app: host.app, rules: host.styleRules(), properties: host.properties(), onchange }), (rules: StyleRule[]) => host.saveStyleRules(rules))
	)
	const reminders = addButton(owner, toolbar, style, 'lucide-bell', 'Reminders', (panel) =>
		mountSaving<ReminderRule[], ComponentProps<typeof RemindersPanel>>(panel, RemindersPanel, (onchange) => ({ app: host.app, rules: host.reminderRules(), properties: host.properties(), hour12: host.hour12(), rulesRing: host.rulesRing(), onchange }), (rules: ReminderRule[]) => host.saveReminderRules(rules))
	)
	const openSchedule = host.openSchedule
	if (openSchedule) addActionButton(owner, reminders, 'lucide-calendar-clock', 'Schedule', openSchedule)
}

/** Adds a toolbar button that does `action` (no panel), after `after`, for as long as `owner` is loaded. */
function addActionButton(owner: Component, after: Element, icon: string, label: string, action: () => void): void {
	const item = createDiv({ cls: 'bases-toolbar-item oxc-toolbar-item' })
	const button = item.createDiv({ cls: 'text-icon-button tappable', attr: { tabindex: '0', role: 'button' } })
	setIcon(button.createSpan('text-button-icon'), icon)
	button.createSpan({ cls: 'text-button-label', text: label })
	after.after(item)
	button.addEventListener('click', action)
	button.addEventListener('keydown', (e) => {
		if (e.key !== 'Enter' && e.key !== ' ') return
		e.preventDefault()
		action()
	})
	owner.register(() => item.remove())
}

/**
 * Mounts a panel whose edits are saved a moment after the last one.
 * @param props - the component's props, given the function its changes go to
 * @param save - saves a change
 */
function mountSaving<T, P extends Record<string, any>>(panel: HTMLElement, component: Svelte<P>, props: (onchange: (value: T) => void) => P, save: (value: T) => void): { close(): void } {
	let timer = 0
	let pending: { value: T } | null = null
	const flush = () => {
		window.clearTimeout(timer)
		if (pending) save(pending.value)
		pending = null
	}
	const mounted = mount(component, {
		target: panel,
		props: props((value) => {
			pending = { value }
			window.clearTimeout(timer)
			timer = window.setTimeout(flush, SAVE_AFTER_MS)
		})
	})
	return {
		close: () => {
			flush()
			void unmount(mounted)
		}
	}
}

/**
 * Adds one button after `after` (or first), toggling its panel.
 * @returns the button's toolbar item, so another can follow it
 */
function addButton(owner: Component, toolbar: Element, after: Element | null, icon: string, label: string, content: PanelContent): HTMLElement {
	const item = createDiv({ cls: 'bases-toolbar-item oxc-toolbar-item' })
	const button = item.createDiv({ cls: 'text-icon-button tappable', attr: { tabindex: '0', role: 'button', 'aria-haspopup': 'dialog' } })
	setIcon(button.createSpan('text-button-icon'), icon)
	button.createSpan({ cls: 'text-button-label', text: label })
	if (after) after.after(item)
	else toolbar.prepend(item)

	let open: (() => void) | null = null
	const toggle = () => {
		if (open) open()
		else open = openPanel(button, label, content, () => (open = null))
	}
	button.addEventListener('click', toggle)
	button.addEventListener('keydown', (e) => {
		if (e.key !== 'Enter' && e.key !== ' ') return
		e.preventDefault()
		toggle()
	})
	owner.register(() => {
		open?.()
		item.remove()
	})
	return item
}

/**
 * Opens a panel under the button; returns the function that closes it. It closes on Escape or a press
 * outside it (and outside a modal it opens, such as the icon picker).
 */
function openPanel(button: HTMLElement, label: string, content: PanelContent, onClosed: () => void): () => void {
	const doc = button.ownerDocument
	const panel = doc.body.createDiv({ cls: 'menu oxc-toolbar-panel', attr: { role: 'dialog', 'aria-label': label } })
	const at = button.getBoundingClientRect()
	const width = Math.min(400, doc.documentElement.clientWidth - 16)
	panel.setCssStyles({
		position: 'fixed',
		top: `${at.bottom + 4}px`,
		left: `${Math.max(8, Math.min(at.left, doc.documentElement.clientWidth - width - 8))}px`,
		width: `${width}px`,
		maxHeight: `${Math.max(200, doc.documentElement.clientHeight - at.bottom - 16)}px`,
		overflow: 'auto',
		padding: 'var(--size-4-3)',
		// Under modals (the icon picker it opens), over the workspace.
		zIndex: 'var(--layer-popover)',
		fontFamily: `"${FLAG_FONT}", var(--font-interface)`
	})
	const mounted = content(panel)
	// (The Enter that opened it may still be held down, and the focus goes to its first button.)
	panel.addEventListener('keydown', ignoreHeldEnter)

	const outside = (e: PointerEvent) => {
		const target = e.target as Element | null
		// A modal it opened is still working in the panel.
		if (panel.contains(target) || button.contains(target) || target?.closest('.modal-container')) return
		close()
	}
	const key = (e: KeyboardEvent) => {
		if (e.key !== 'Escape' || doc.querySelector('.modal-container')) return
		e.preventDefault()
		close()
	}
	doc.addEventListener('pointerdown', outside, true)
	doc.addEventListener('keydown', key, true)
	// Keyboard users land in the panel; Escape brings them back to the button.
	panel.querySelector<HTMLElement>('button, select, input')?.focus()

	let closed = false
	function close() {
		if (closed) return
		closed = true
		doc.removeEventListener('pointerdown', outside, true)
		doc.removeEventListener('keydown', key, true)
		const hadFocus = panel.contains(doc.activeElement)
		mounted.close()
		panel.remove()
		if (hadFocus) button.focus()
		onClosed()
	}
	return close
}
