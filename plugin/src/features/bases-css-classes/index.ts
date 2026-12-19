/*
	──────────────────────────────
	   cssclasses for Bases
	──────────────────────────────
	A base can carry `cssclasses`, as a note's properties can, so a CSS snippet can style one base and leave the
	others alone. Top-level classes apply to every view of the base; a view's own `cssclasses` only while that
	view is on screen. They go on the element that holds the base's toolbar and its view: the tab's
	`.view-content` for a `.base` file, the `.bases-embed` element for `![[x.base]]` and for a ```base block.

	→ KEY: Obsidian has no API for any of this. Every base on screen (tab, embed, code block) is drawn by one
	  internal "query controller", which asks the Bases core plugin's `getViewFactory()` for its view. Wrapping that
	  method meets every controller as it first draws a view; wrapping the controller class's `update()` (which runs
	  after a view is picked, and after the base is re-read when it changes) keeps the classes current.
	→ GOTCHA: a base already drawn before this starts (an embed in a note left open while the feature is switched
	  on) gets its classes the next time Obsidian updates it. Open `.base` tabs are found and done at once.
	→ If Obsidian's internals change, nothing is wrapped and bases show as they would without Oxidian.
*/
import type OxidianPlugin from '../../main'
import { AddedClasses } from './added-classes'
import { baseCssClasses, type BaseQuery } from './classes'

/** Obsidian's internal query controller behind one base on screen (1.15.1): only what this uses. */
interface BasesController {
	/** The base as Obsidian holds it; null until it has been read without error. */
	query: BaseQuery | null
	/** The name of the view on screen. */
	viewName: string
	/** `.bases-view`, the view's element. Its parent holds the toolbar too, and gets the classes. */
	viewContainerEl: HTMLElement
	/** Picks the view to show and draws it; runs on every view switch and every time the base is re-read. */
	update(this: BasesController, ...args: unknown[]): unknown
}

/** What the Bases core plugin hands a controller to create its view (`BasesViewFactory`). */
type ViewFactory = (controller: BasesController, containerEl: HTMLElement) => unknown

/** The Bases core plugin's instance: only what this uses. */
interface BasesPlugin {
	/** The factory for a view type, or null when no view of that type is registered. */
	getViewFactory(this: BasesPlugin, type: string): ViewFactory | null
}

/** An app with Obsidian's internal plugin list (not in the API's types). */
type AppWithInternalPlugins = { internalPlugins?: { getEnabledPluginById?(id: string): unknown } }

/** On each wrapper this puts in place: the function it wraps, so a reloaded Oxidian never wraps its own wrapper. */
const originalKey = Symbol.for('project-oxidian.bases-css-classes.original')
type Wrapped<F> = F & { [originalKey]?: F }

/**
 * @description Applies `cssclasses` from a base (its top level and the view on screen) to every base Obsidian
 *   draws: `.base` tabs, `![[x.base]]` embeds and ```base code blocks. Follows view switches, edits to the base
 *   (in the file or the Bases toolbar) and the settings toggle; takes every class it added away when Oxidian
 *   unloads or the setting is turned off.
 * @param plugin - Oxidian; its `integrations.basesCssClasses` setting turns this on and off
 */
export function registerBasesCssClasses(plugin: OxidianPlugin) {
	const { app } = plugin
	const enabled = () => plugin.settings.data.integrations.basesCssClasses
	const added = new AddedClasses()
	/** Controllers met so far (weakly: a closed base lets go of its own), to show again when the setting changes. */
	let controllers = new Set<WeakRef<BasesController>>()
	const knownControllers = new WeakSet<BasesController>()
	/** Each controller class whose `update()` is wrapped, with how to put it back. */
	const patchedClasses = new Map<BasesController, () => void>()
	/** The wrapped Bases plugin, with how to put its `getViewFactory` back. */
	let wrappedBases: { bases: BasesPlugin; restore(): void } | null = null
	let active = true
	let reported = false

	/** Puts the classes `controller`'s base asks for on its element (none while the setting is off). */
	const show = (controller: BasesController) => {
		const root = controller.viewContainerEl?.parentElement
		if (root) added.set(root, enabled() ? baseCssClasses(controller.query, controller.viewName) : [])
	}

	/**
	 * `show`, from inside Obsidian's own drawing of a base: an error here is reported once and goes no further, so
	 * a mistake in this feature costs a base its classes, never its drawing.
	 */
	const showSafely = (controller: BasesController) => {
		if (!active) return
		try {
			show(controller)
		} catch (error) {
			if (reported) return
			reported = true
			console.error('[Oxidian] Bases cssclasses: could not apply a base\'s classes; bases show without them.', error)
		}
	}

	/** Wraps the `update()` of `controller`'s class (once per class), so every base of that class follows its changes. */
	const patchClass = (controller: BasesController) => {
		const proto = Object.getPrototypeOf(controller) as BasesController
		if (patchedClasses.has(proto)) return
		const current = proto.update as Wrapped<BasesController['update']>
		const original = current[originalKey] ?? current
		const wrapped: Wrapped<BasesController['update']> = function (this: BasesController, ...args: unknown[]) {
			const result = original.apply(this, args)
			adopt(this)
			return result
		}
		wrapped[originalKey] = original
		proto.update = wrapped
		patchedClasses.set(proto, () => {
			// (Left in place, inert once `active` is false, if something else has since wrapped it: putting the
			// original back would take theirs away too.)
			if (proto.update === wrapped) proto.update = original
		})
	}

	/** Starts following `controller` (if it looks like Obsidian's query controller) and shows its classes now. */
	const adopt = (controller: BasesController | null | undefined) => {
		if (!active || !controller || typeof controller.update !== 'function' || !controller.viewContainerEl) return
		if (!knownControllers.has(controller)) {
			knownControllers.add(controller)
			for (const ref of controllers) if (!ref.deref()) controllers.delete(ref)
			controllers.add(new WeakRef(controller))
			patchClass(controller)
		}
		showSafely(controller)
	}

	/** Wraps the Bases core plugin's `getViewFactory()` so every controller is adopted as it creates a view. */
	const wrapBases = () => {
		const bases = (app as unknown as AppWithInternalPlugins).internalPlugins?.getEnabledPluginById?.('bases') as BasesPlugin | null | undefined
		if (!bases || wrappedBases?.bases === bases || typeof bases.getViewFactory !== 'function') return
		wrappedBases?.restore()

		const current = bases.getViewFactory as Wrapped<BasesPlugin['getViewFactory']>
		const original = current[originalKey] ?? current
		const wrapped: Wrapped<BasesPlugin['getViewFactory']> = function (this: BasesPlugin, type: string) {
			const factory = original.call(this, type)
			if (!factory) return factory
			return (controller: BasesController, containerEl: HTMLElement) => {
				adopt(controller)
				return factory(controller, containerEl)
			}
		}
		wrapped[originalKey] = original
		bases.getViewFactory = wrapped
		wrappedBases = {
			bases,
			restore() {
				if (bases.getViewFactory !== wrapped) return
				// Obsidian's own method lives on the class: removing the wrapper brings it back.
				delete (bases as Partial<BasesPlugin>).getViewFactory
				if (bases.getViewFactory !== original) bases.getViewFactory = original
			}
		}
	}

	/** Adopts the controller of every open `.base` tab (ones drawn before this started), and wraps Bases if it is on. */
	const sweep = () => {
		wrapBases()
		for (const leaf of app.workspace.getLeavesOfType('bases')) adopt((leaf.view as unknown as { controller?: BasesController }).controller)
	}

	wrapBases()
	app.workspace.onLayoutReady(sweep)
	// (A `.base` tab opened later, or Bases turned on later.)
	plugin.registerEvent(app.workspace.on('layout-change', sweep))

	const unsubscribe = plugin.settings.onChange(() => {
		if (!enabled()) {
			added.clear()
			return
		}
		for (const ref of controllers) {
			const controller = ref.deref()
			if (controller) showSafely(controller)
		}
	})

	plugin.register(() => {
		active = false
		unsubscribe()
		wrappedBases?.restore()
		wrappedBases = null
		for (const restore of patchedClasses.values()) restore()
		patchedClasses.clear()
		controllers = new Set()
		added.clear()
	})
}
