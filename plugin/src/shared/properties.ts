import { Menu, Notice, setIcon, type App, type TFile } from 'obsidian'
import { variablesProperty } from '../features/variables/service'

/** One of Obsidian's property types (text, list, number, checkbox, date, tags…); internal API. */
interface PropertyWidget {
	type: string
	icon: string
	render(el: HTMLElement, value: unknown, ctx: { app: App; key: string; sourcePath: string; hoverSource: string; onChange(value: unknown): void; blur(): void }): unknown
}

interface TypeManager {
	getTypeInfo(key: string, value: unknown): { expected: PropertyWidget; inferred: PropertyWidget }
}

const typeManager = (app: App) => (app as unknown as { metadataTypeManager?: TypeManager }).metadataTypeManager

/**
 * A note's properties, editable in place, drawn with Obsidian's own property types and classes so they
 * look and behave as in a note. `hidden` keys (the note kind's own flag, such as `oxidian-drawing`) aren't
 * shown; `variables` is written from the note's values, so it's shown but can't be edited. Returns a cleanup.
 */
export function renderProperties(app: App, el: HTMLElement, path: string, hidden: readonly string[]): () => void {
	const root = el.createDiv({ cls: ['metadata-container', 'oxidian-drawing-properties'] })
	const file = () => app.vault.getFileByPath(path)
	let stale = false
	let adding = false
	/** What the widgets returned (components with their own cleanup). */
	let rendered: unknown[] = []
	const unloadWidgets = () => {
		for (const r of rendered) (r as { unload?(): void } | null)?.unload?.()
		rendered = []
	}

	const write = (change: (fm: Record<string, unknown>) => void) => {
		const f = file()
		if (f) void app.fileManager.processFrontMatter(f, change)
	}

	const draw = () => {
		stale = false
		unloadWidgets()
		root.empty()
		const f = file()
		const fm: Record<string, unknown> = (f && app.metadataCache.getFileCache(f)?.frontmatter) || {}
		const list = root.createDiv({ cls: 'metadata-properties' })
		for (const [key, value] of Object.entries(fm)) {
			if (hidden.includes(key) || key === 'position') continue
			row(list, key, value, f)
		}
		if (adding) row(list, '', null, f, true)
		const add = root.createDiv({ cls: ['metadata-add-button', 'text-icon-button'], attr: { tabindex: '0' } })
		setIcon(add.createSpan({ cls: 'text-button-icon' }), 'lucide-plus')
		add.createSpan({ cls: 'text-button-label', text: 'Add property' })
		add.addEventListener('click', () => {
			adding = true
			draw()
		})
	}

	const row = (list: HTMLElement, key: string, value: unknown, f: TFile | null, isNew = false) => {
		const prop = list.createDiv({ cls: 'metadata-property', attr: { 'data-property-key': key } })
		const keyEl = prop.createDiv({ cls: 'metadata-property-key' })
		const iconEl = keyEl.createSpan({ cls: ['metadata-property-icon', 'clickable-icon'], attr: { 'aria-label': 'Property options' } })
		const input = keyEl.createEl('input', { cls: 'metadata-property-key-input', attr: { type: 'text', autocapitalize: 'none', enterkeyhint: 'next', 'aria-label': 'Property name' } })
		input.value = key
		// Named for screen readers without Obsidian's hover tooltip (which any aria-label gets).
		input.style.setProperty('--no-tooltip', 'true')
		const valueEl = prop.createDiv({ cls: 'metadata-property-value' })
		const readOnly = key === variablesProperty
		// As Obsidian's own panel: the type that fits the value (a value not matching its property's
		// assigned type is shown as it is, not forced into that type's widget).
		const widget = typeManager(app)?.getTypeInfo(key, value)?.inferred
		if (widget) valueEl.setAttr('data-property-type', widget.type)
		if (isNew) requestAnimationFrame(() => input.focus())

		setIcon(iconEl, widget?.icon ?? 'lucide-text')
		iconEl.addEventListener('click', (e) => {
			if (!key || readOnly) return
			const menu = new Menu()
			menu.addItem((item) =>
				item
					.setTitle('Remove')
					.setIcon('lucide-trash-2')
					.setWarning(true)
					.onClick(() => write((fm) => void delete fm[key]))
			)
			menu.showAtMouseEvent(e)
		})

		const rename = () => {
			const next = input.value.trim()
			if (isNew) {
				adding = false
				if (next) write((fm) => void (next in fm || (fm[next] = null)))
				else draw()
				return
			}
			if (next === key) return
			if (!next) {
				write((fm) => void delete fm[key])
				return
			}
			write((fm) => {
				if (next in fm) {
					new Notice(`Oxidian: there's already a property called “${next}”.`)
					return
				}
				// Keeps the property's place in the list.
				const entries = Object.entries(fm)
				for (const k of Object.keys(fm)) delete fm[k]
				for (const [k, v] of entries) fm[k === key ? next : k] = v
			})
		}
		input.readOnly = readOnly
		input.addEventListener('keydown', (e) => {
			e.stopPropagation()
			if (e.key === 'Enter') input.blur()
			if (e.key === 'Escape') {
				input.value = key
				input.blur()
			}
		})
		input.addEventListener('blur', rename)

		if (readOnly || !widget || (value && typeof value === 'object' && !Array.isArray(value))) {
			prop.addClass('is-read-only')
			valueEl.createDiv({ cls: 'oxidian-drawing-property-text', text: describe(value) })
			if (readOnly) valueEl.setAttr('aria-label', 'Written from the drawing\u2019s values')
			return
		}
		const r = widget.render(valueEl, value, {
			app,
			key,
			sourcePath: f?.path ?? path,
			hoverSource: 'preview',
			onChange: (next) => {
				if (key) write((fm) => void (fm[key] = next))
			},
			blur: () => {}
		})
		rendered.push(r)
	}

	const ref = app.metadataCache.on('changed', (changed) => {
		if (changed.path !== path) return
		// Not while typing in it: drawing it again would take the focus away.
		if (root.contains(root.ownerDocument.activeElement)) stale = true
		else draw()
	})
	const onFocusOut = (e: FocusEvent) => {
		if (stale && !root.contains(e.relatedTarget as Node | null)) setTimeout(() => stale && !root.contains(root.ownerDocument.activeElement) && draw(), 0)
	}
	root.addEventListener('focusout', onFocusOut)
	// Keys typed here are the properties', not the drawing's shortcuts.
	root.addEventListener('keydown', (e) => e.stopPropagation())
	draw()
	return () => {
		app.metadataCache.offref(ref)
		unloadWidgets()
		root.remove()
	}
}

function describe(value: unknown): string {
	if (value === null || value === undefined) return ''
	if (typeof value !== 'object') return String(value)
	if (Array.isArray(value)) return value.map(describe).join(', ')
	return Object.entries(value as Record<string, unknown>)
		.map(([k, v]) => `${k} = ${describe(v)}`)
		.join(', ')
}
