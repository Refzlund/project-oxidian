import type { App, EventRef, Plugin } from 'obsidian'

/**
 * Obsidian's property types (Text, Number, File, …) are objects in an internal registry,
 * `app.metadataTypeManager.registeredTypeWidgets`. There is no public API to add one, so this
 * mirrors the shape Obsidian 1.15 uses for its own types. If Obsidian changes it,
 * `registerPropertyWidget` does nothing and the property falls back to Obsidian's own editor.
 */
export interface PropertyWidgetContext {
	app: App
	key: string
	sourcePath: string
	onChange(value: unknown): void
	blur(): void
}

export interface RenderedPropertyWidget {
	focus(mode?: 'both' | 'start' | 'end'): void
	/** Obsidian's own editors have these too; Bases filters check `type` and call `setValue`. */
	type?: string
	setValue?(value: unknown): void
}

export interface PropertyWidget {
	type: string
	name(): string
	icon: string
	reservedKeys?: string[]
	validate(value: unknown): boolean
	render(containerEl: HTMLElement, value: unknown, context: PropertyWidgetContext): RenderedPropertyWidget
}

interface MetadataTypeManager {
	registeredTypeWidgets?: Record<string, PropertyWidget>
	/** Property name (lowercase) → assigned type; what types.json holds. */
	assignedWidgets?: Record<string, { name: string; widget: string }>
	/** Sets a property's type and saves it to types.json, like choosing it in the type menu. */
	setType?(name: string, type: string): Promise<void>
	on?(name: 'changed', callback: (key?: string) => void): EventRef
	trigger?(name: 'changed', key: string): void
}

const managerOf = (app: App) =>
	(app as unknown as { metadataTypeManager?: MetadataTypeManager }).metadataTypeManager

function registry(app: App): Record<string, PropertyWidget> | null {
	const widgets = managerOf(app)?.registeredTypeWidgets
	return widgets && typeof widgets === 'object' ? widgets : null
}

/** Property names the plugin has already given a type once, so it never does so again. */
export interface AssignedOnce {
	has(key: string): boolean
	add(key: string): void
}

/**
 * Gives the property `name` the type `type` by default.
 *
 * - Obsidian 1.16+: `Plugin.registerPropertyType`, which applies while the plugin is loaded and never
 *   overrides the user's own choice.
 * - Obsidian 1.15: there is no such API, and anything put into Obsidian's type list gets saved to
 *   types.json on the next save anyway. So the type is set the same way as choosing it in the type menu
 *   (`setType`, saved), but only if the property has no type yet, and only **once**: `assignedOnce`
 *   remembers it, so if the user later picks another type or "Automatic", the plugin leaves that alone.
 */
export function assignPropertyType(plugin: Plugin, name: string, type: string, assignedOnce: AssignedOnce) {
	const key = name.trim().toLowerCase()
	if (!key) return

	const modern = (plugin as unknown as { registerPropertyType?: (name: string, type: string) => void })
		.registerPropertyType
	if (typeof modern === 'function') {
		modern.call(plugin, name.trim(), type)
		return
	}

	const manager = managerOf(plugin.app)
	if (!manager?.assignedWidgets || typeof manager.setType !== 'function') return
	if (assignedOnce.has(key)) return
	assignedOnce.add(key)
	if (Object.hasOwn(manager.assignedWidgets, key)) return
	void manager.setType(name.trim(), type)
}

/** Runs `callback` whenever a property's type changes (the type menu, or types.json reloading). */
export function onPropertyTypesChanged(plugin: Plugin, callback: () => void) {
	const ref = managerOf(plugin.app)?.on?.('changed', callback)
	if (ref) plugin.registerEvent(ref)
}

/** Asks Obsidian to redraw every property of the given type (e.g. after its editor is gone on unload). */
export function redrawPropertiesOfType(app: App, type: string) {
	const manager = managerOf(app)
	for (const key of propertiesOfType(app, type)) manager?.trigger?.('changed', key)
}

/** Names (lowercase) of the properties that currently have the given type. */
export function propertiesOfType(app: App, type: string): Set<string> {
	const names = new Set<string>()
	const assigned = managerOf(app)?.assignedWidgets
	if (!assigned) return names
	for (const [key, entry] of Object.entries(assigned)) {
		if (entry?.widget === type) names.add(key)
	}
	return names
}

/**
 * @description Moves every property still set to a type the plugin no longer provides onto one of
 * Obsidian's own (saved to types.json, as choosing it in the type menu would). A property the person
 * set to something else is left alone. Does nothing where Obsidian's type list isn't found.
 * @param retired - the type no longer provided, e.g. `oxidian-repeat`
 * @param replacement - Obsidian's type to use instead: `text`, `multitext`, …
 * @returns the property names it changed
 */
export function retirePropertyType(app: App, retired: string, replacement: string): string[] {
	const manager = managerOf(app)
	if (!manager?.assignedWidgets || typeof manager.setType !== 'function') return []
	const changed: string[] = []
	for (const entry of Object.values(manager.assignedWidgets)) {
		if (entry?.widget !== retired) continue
		changed.push(entry.name)
		void manager.setType(entry.name, replacement)
	}
	return changed
}

/** Adds a property type. Returns a function that removes it again, or null if Obsidian's registry wasn't found. */
export function registerPropertyWidget(app: App, widget: PropertyWidget): (() => void) | null {
	const widgets = registry(app)
	if (!widgets) {
		console.warn(`[Oxidian] Could not add the "${widget.type}" property type: Obsidian's property registry changed.`)
		return null
	}
	widgets[widget.type] = widget
	return () => {
		if (widgets[widget.type] === widget) delete widgets[widget.type]
	}
}
