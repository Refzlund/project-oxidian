/*
	──────────────────────────────
	   Property-name suggestions
	──────────────────────────────
	Suggests the vault's real property names under a field where a person names a property, as Obsidian
	does when you add a property to a note: each name with its type's icon, in the capitals the vault uses,
	so a typo (`Start date ` for `Start Date`) is picked from a list instead of typed.

	→ The names come from `metadataCache.getAllPropertyInfos()` and the icons from the type manager:
	  internal APIs, the ones Obsidian's own property suggestions use. When either is missing (a future
	  Obsidian), the names are gathered from the notes' frontmatter and shown without icons.
	→ The ranking is `matchProperties`, a pure function; the suggest classes only wire it to a field.
*/

import { AbstractInputSuggest, setIcon, type App } from 'obsidian'

/** A property the vault has, as a suggestion shows it. */
export interface PropertyChoice {
	/** The name in the capitals the vault uses (`Start Date`). */
	name: string
	/** Its type's icon (`lucide-calendar-clock`), or null when unknown. */
	icon: string | null
}

/** What Obsidian's internal property registry answers; only the parts used here. */
interface PropertyInfo {
	name?: string
	widget?: string
}

/**
 * @description Every property name the vault uses, once each (capitals as the vault has them), with its type's icon.
 * @param app - the app, for the metadata cache and the type manager
 */
export function vaultProperties(app: App): PropertyChoice[] {
	const internal = app.metadataCache as unknown as { getAllPropertyInfos?(): Record<string, PropertyInfo> }
	const widgets = (app as unknown as { metadataTypeManager?: { registeredTypeWidgets?: Record<string, { icon?: string }> } }).metadataTypeManager?.registeredTypeWidgets
	const infos = typeof internal.getAllPropertyInfos === 'function' ? internal.getAllPropertyInfos() : null
	if (infos) {
		return Object.entries(infos).map(([key, info]) => ({
			name: info.name ?? key,
			icon: (info.widget && widgets?.[info.widget]?.icon) || null
		}))
	}
	// RECOVER: without the registry, read the names straight from the notes (no type icons then).
	const byLower = new Map<string, PropertyChoice>()
	for (const file of app.vault.getMarkdownFiles()) {
		for (const name of Object.keys(app.metadataCache.getFileCache(file)?.frontmatter ?? {})) {
			if (name !== 'position' && !byLower.has(name.toLowerCase())) byLower.set(name.toLowerCase(), { name, icon: null })
		}
	}
	return [...byLower.values()]
}

/**
 * @description The properties to suggest for what was typed: names starting with it first, then names
 * containing it, each group alphabetical; never one already chosen. Capitals are ignored throughout.
 * @param all - the vault's properties (`vaultProperties`)
 * @param query - what was typed; empty suggests everything
 * @param chosen - names the field already holds, left out
 */
export function matchProperties(all: readonly PropertyChoice[], query: string, chosen: readonly string[] = []): PropertyChoice[] {
	const typed = query.trim().toLowerCase()
	const taken = new Set(chosen.map((n) => n.trim().toLowerCase()))
	const open = all.filter((p) => !taken.has(p.name.toLowerCase()))
	const byName = (a: PropertyChoice, b: PropertyChoice) => a.name.localeCompare(b.name)
	if (!typed) return [...open].sort(byName)
	const starts = open.filter((p) => p.name.toLowerCase().startsWith(typed)).sort(byName)
	const contains = open.filter((p) => !p.name.toLowerCase().startsWith(typed) && p.name.toLowerCase().includes(typed)).sort(byName)
	return [...starts, ...contains]
}

/** Draws one suggestion the way Obsidian's property suggestions look: the type icon, then the name. */
function renderChoice(choice: PropertyChoice, el: HTMLElement): void {
	el.addClass('mod-complex')
	const icon = el.createDiv({ cls: 'suggestion-icon' }).createSpan({ cls: 'suggestion-flair' })
	if (choice.icon) setIcon(icon, choice.icon)
	el.createDiv({ cls: 'suggestion-content' }).createDiv({ cls: 'suggestion-title', text: choice.name })
}

/**
 * Property-name suggestions under a field. What counts as the typed text, what is already chosen, and what
 * picking does are the field's own (see `forMultiSelect` and `forCommaList`).
 */
export class PropertyNameSuggest extends AbstractInputSuggest<PropertyChoice> {
	constructor(
		app: App,
		el: HTMLInputElement | HTMLDivElement,
		private readonly typedOf: (raw: string) => string,
		private readonly chosen: () => string[],
		private readonly pick: (name: string) => void
	) {
		super(app, el)
		this.limit = 50
	}

	protected getSuggestions(raw: string): PropertyChoice[] {
		return matchProperties(vaultProperties(this.app), this.typedOf(raw), this.chosen())
	}

	renderSuggestion(choice: PropertyChoice, el: HTMLElement): void {
		renderChoice(choice, el)
	}

	selectSuggestion(choice: PropertyChoice): void {
		// Close FIRST: while the list is open it takes the keyboard, so the Enter a multi-select pick
		// sends would never reach the field.
		this.close()
		this.pick(choice.name)
	}
}

/**
 * @description Suggestions for one input of Obsidian's multi-select (a list option in a Bases view's
 * settings): picking a name types it and presses Enter, which is how the multi-select turns text into a pill.
 * @param input - the multi-select's `contenteditable` input
 */
export function forMultiSelect(app: App, input: HTMLDivElement): PropertyNameSuggest {
	const pills = () => [...(input.parentElement?.querySelectorAll('.multi-select-pill-content') ?? [])].map((p) => p.textContent ?? '')
	const suggest: PropertyNameSuggest = new PropertyNameSuggest(app, input, (raw) => raw, pills, (name) => {
		// A click on the suggestion took focus away, and the multi-select only answers Enter while focused.
		input.focus()
		input.textContent = name
		input.dispatchEvent(new InputEvent('input', { bubbles: true }))
		// → GOTCHA: that `input` event opens these suggestions again, and an open list takes Enter for
		//   itself (measured in Obsidian 1.15: the key never reached the field and no pill was made).
		//   So close it again before the Enter that turns the text into a pill.
		suggest.close()
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))
	})
	return suggest
}

/**
 * @description Suggestions for a text field holding names separated by commas (`Start, Start Date`): the
 * typed text is the part after the last comma, and picking replaces that part.
 * @param onPicked - called with the field's new text (to save it)
 */
export function forCommaList(app: App, input: HTMLInputElement, onPicked: (text: string) => void): PropertyNameSuggest {
	const parts = (text: string) => text.split(',')
	return new PropertyNameSuggest(
		app,
		input,
		(raw) => parts(raw).at(-1) ?? '',
		() => parts(input.value).slice(0, -1),
		(name) => {
			const before = parts(input.value).slice(0, -1).map((p) => p.trim()).filter(Boolean)
			input.value = [...before, name].join(', ')
			onPicked(input.value)
		}
	)
}
