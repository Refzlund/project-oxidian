import { flushSync, mount, unmount, type Component } from 'svelte'

/**
 * Svelte editors mounted into Obsidian's Properties panel and Bases cells. Obsidian doesn't tell a
 * property editor when it is thrown away, and Svelte keeps a document-level event listener per mounted
 * root. An editor is unmounted when its container gets something else (Obsidian empties and reuses the
 * container, e.g. when switching notes or changing the type), and all of them when the plugin unloads.
 *
 * Editors whose container is merely detached are kept: Bases pools off-screen table rows and attaches
 * them again later without re-rendering, so their editor must still be there.
 */
const mounted = new Map<
	HTMLElement,
	{ component: ReturnType<typeof mount>; root: Element | null; detachedSince?: number }
>()

/** How long a detached editor is kept for a possible re-attach (Bases pooling) before it is released. */
const keepDetachedMs = 10 * 60 * 1000

function unmountReplaced() {
	cleanupScheduled = false
	const now = Date.now()
	for (const [container, entry] of mounted) {
		const replaced = !entry.root || !container.contains(entry.root)
		if (!replaced) {
			// Rows Obsidian throws away aren't emptied, just dropped: release those after a while.
			if (entry.root?.isConnected) entry.detachedSince = undefined
			else entry.detachedSince ??= now
			if (entry.detachedSince === undefined || now - entry.detachedSince < keepDetachedMs) continue
		}
		void unmount(entry.component)
		mounted.delete(container)
	}
}

/** Periodic clean-up (the plugin calls this on an interval), so dropped editors are released even when nothing new is mounted. */
export function sweepPropertyEditors() {
	unmountReplaced()
}

// Mounting many editors at once (a Bases table) checks for replaced ones once afterwards, not per editor.
let cleanupScheduled = false
function scheduleCleanup() {
	if (cleanupScheduled) return
	cleanupScheduled = true
	window.setTimeout(unmountReplaced, 0)
}

export function mountPropertyEditor<Props extends Record<string, unknown>>(
	containerEl: HTMLElement,
	component: Component<Props>,
	props: Props
) {
	const previous = mounted.get(containerEl)
	if (previous) {
		void unmount(previous.component)
		mounted.delete(containerEl)
	}
	scheduleCleanup()
	containerEl.empty()
	const instance = mount(component, { target: containerEl, props })
	// Run the component's effects now (bind:this, attached suggesters), because Obsidian may focus the
	// editor straight after render returns.
	flushSync()
	mounted.set(containerEl, { component: instance, root: containerEl.lastElementChild })
}

export function unmountPropertyEditors() {
	for (const entry of mounted.values()) void unmount(entry.component)
	mounted.clear()
}
