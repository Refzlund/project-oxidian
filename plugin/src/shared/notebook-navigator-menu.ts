import { Menu, TFolder, type MenuItem } from 'obsidian'
import type OxidianPlugin from '../main'

/*
	──────────────────────────────
	 "New …" in Notebook Navigator
	──────────────────────────────
	"New drawing", "New spreadsheet" and later kinds in Notebook Navigator's folder menus, next to its
	own "New canvas" and "New base".

	Notebook Navigator builds those menus itself: they don't go through Obsidian's `file-menu` event,
	and its menu API only reaches the folder tree's menu (at the end of it), not the menu of the file
	list's empty space. So shown menus are looked at: one with Notebook Navigator's "new" items (its
	"New folder" and "New note from template" icons) gets our items after them. The folder is the
	right-clicked item's, else the one its menu API reported while building the menu (the folder tree,
	from the keyboard), else the folder the file list shows.

	→ `Menu.prototype.showAtMouseEvent`/`showAtPosition` are wrapped ONCE for every item.
*/

/** One "New …" item. */
export interface NewItem {
	title: string
	/** Lucide icon; also how an item already added to a menu is recognised. */
	icon: string
	enabled(): boolean
	create(folder: TFolder): void
}

interface NavigatorApi {
	menus?: { registerFolderMenu?(fn: (ctx: { folder: TFolder }) => void): () => void }
	selection?: { getNavItem?(): { folder: TFolder | null } }
}

type MenuInternals = Menu & { items?: (MenuItem & { dom?: HTMLElement; iconEl?: HTMLElement })[] }

const hasIcon = (item: { iconEl?: HTMLElement }, name: string) => !!item.iconEl?.querySelector(`svg.${name}`)
/** Notebook Navigator's "new" items, in the order it adds them (after "New folder"). */
const newItemIcons = ['lucide-layout-grid', 'lucide-database', 'excalidraw-icon', 'lucide-pencil']

const registries = new WeakMap<OxidianPlugin, NewItem[]>()

/** Adds an item to Notebook Navigator's folder menus, installing the menu hook on first use. */
export function registerNavigatorNewItem(plugin: OxidianPlugin, entry: NewItem) {
	const existing = registries.get(plugin)
	if (existing) {
		existing.push(entry)
		return
	}
	const entries = [entry]
	registries.set(plugin, entries)
	plugin.register(() => registries.delete(plugin))
	install(plugin, entries)
}

function install(plugin: OxidianPlugin, entries: NewItem[]) {
	const { app } = plugin
	const api = () => (app as unknown as { plugins?: { getPlugin?(id: string): { api?: NavigatorApi } | null } }).plugins?.getPlugin?.('notebook-navigator')?.api ?? null

	let active = true
	plugin.register(() => (active = false))

	// Its menu API, registered with again whenever Notebook Navigator is reloaded (a new API object).
	let reported: { folder: TFolder; at: number } | null = null
	let registeredWith: NavigatorApi | null = null
	let unregister: (() => void) | null = null
	const watchApi = () => {
		const current = api()
		if (current === registeredWith) return
		unregister?.()
		unregister = null
		reported = null
		registeredWith = current
		unregister =
			current?.menus?.registerFolderMenu?.(({ folder }) => {
				// Adds nothing here (that would go at the menu's end): only remembers which folder it is.
				if (folder instanceof TFolder) reported = { folder, at: Date.now() }
			}) ?? null
	}
	app.workspace.onLayoutReady(watchApi)
	plugin.registerEvent(app.workspace.on('layout-change', watchApi))
	plugin.register(() => unregister?.())

	/** The folder item right-clicked, from the menu's event (Notebook Navigator's items carry `data-path`). */
	const folderAt = (target: EventTarget | null | undefined): TFolder | null => {
		const path = target instanceof Element ? target.closest('[data-path]')?.getAttribute('data-path') : null
		const found = path ? app.vault.getAbstractFileByPath(path) : null
		return found instanceof TFolder ? found : null
	}

	const handled = new WeakSet<Menu>()
	const addTo = (menu: MenuInternals, event: Event | undefined) => {
		if (!active || handled.has(menu)) return
		handled.add(menu)
		const items = menu.items
		if (!items?.length) return
		const newFolder = items.findIndex((i) => hasIcon(i, 'lucide-folder-plus'))
		if (newFolder < 0 || !items.some((i) => hasIcon(i, 'lucide-notepad-text-dashed'))) return
		const wanted = entries.filter((e) => e.enabled() && !items.some((i) => hasIcon(i, e.icon)))
		if (!wanted.length) return
		const recent = reported && Date.now() - reported.at < 2000 ? reported.folder : null
		reported = null
		const folder = folderAt(event?.target) ?? recent ?? api()?.selection?.getNavItem?.()?.folder ?? null
		if (!folder) return

		let at = newFolder
		while (at + 1 < items.length && newItemIcons.some((icon) => hasIcon(items[at + 1], icon))) at++
		for (const entry of wanted) {
			menu.addItem((item) =>
				item
					.setTitle(entry.title)
					.setIcon(entry.icon)
					.onClick(() => {
						if (active && entry.enabled()) entry.create(folder)
					})
			)
			// Moved from the end to after the "new" items (and after the ones added before it).
			const added = items.pop()!
			items.splice(at + 1, 0, added)
			if (added.dom && items[at]?.dom) items[at].dom!.after(added.dom)
			at++
		}
	}

	const proto = Menu?.prototype as unknown as Record<'showAtMouseEvent' | 'showAtPosition', (...args: unknown[]) => unknown> | undefined
	if (!proto) return
	for (const name of ['showAtMouseEvent', 'showAtPosition'] as const) {
		const original = proto[name]
		if (typeof original !== 'function') continue
		const wrapper = function (this: Menu, ...args: unknown[]) {
			try {
				if (active) {
					watchApi()
					addTo(this as MenuInternals, name === 'showAtMouseEvent' && args[0] instanceof Event ? args[0] : undefined)
				}
			} catch (error) {
				console.error('[Oxidian] Could not add "New …" items to a menu', error)
			}
			return original.apply(this, args)
		}
		proto[name] = wrapper
		plugin.register(() => {
			if (proto[name] === wrapper) proto[name] = original
		})
	}
}
