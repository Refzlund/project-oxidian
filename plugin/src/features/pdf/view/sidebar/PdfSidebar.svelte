<!--
	The PDF view's sidebar (design → The sidebar): a toolbar of tabs (Pages, Outline, Bookmarks, Notes and any
	registered ones) with a hide button, the tab's panel, and a drag handle on the right edge for its width.
	On phones and in narrow panes it is a drawer over the pages, with a scrim that closes it. State lives in
	`sidebar-state.svelte.ts`; the PDF in the `SidebarSource`.
-->
<script lang="ts">
	import { setIcon } from 'obsidian'
	import { untrack } from 'svelte'
	import BookmarksTab from './BookmarksTab.svelte'
	import NotesTab from './NotesTab.svelte'
	import OutlineTab from './OutlineTab.svelte'
	import PagesTab from './PagesTab.svelte'
	import { builtInTabs, clampWidth, maxWidth, minWidth, type SidebarState } from './sidebar-state.svelte'
	import type { SidebarSource } from './source'
	import type { ThumbnailCache } from './thumbnails'

	let {
		source,
		sidebar,
		thumbnails,
		onwidthchange,
		onclose
	}: {
		source: SidebarSource
		sidebar: SidebarState
		thumbnails: ThumbnailCache<HTMLCanvasElement>
		/** The width was changed by hand (stored by the view). */
		onwidthchange: (width: number) => void
		/** The sidebar asked to close: its hide button, the drawer's scrim or Escape, or a jump from the drawer. */
		onclose: () => void
	} = $props()

	const uid = $props.id()
	const labelId = `${uid}-label`
	const tabId = (id: string) => `${uid}-tab-${id}`
	const panelId = (id: string) => `${uid}-panel-${id}`

	const icon = (name: string) => (el: HTMLElement) => setIcon(el, name)

	const tabs = $derived([...builtInTabs, ...source.registry.tabs.map(({ id, label, icon }) => ({ id, label, icon }))])
	/** The tab shown; Pages when the chosen one was unregistered. */
	const active = $derived(tabs.some((tab) => tab.id === sidebar.tab) ? sidebar.tab : 'pages')
	/** A registered tab that asks for room (organising's grid) widens the sidebar while it is shown. */
	const wide = $derived(source.registry.tabs.some((tab) => tab.id === active && tab.wide))

	/** The tab buttons by tab id, for moving the focus between them. */
	const tabButtons: Record<string, HTMLElement> = {}

	/** Keeps an element in a lookup while it is mounted (a plain object: nothing reacts to it). */
	const keep = (into: Record<string, HTMLElement>, key: string) => (el: HTMLElement) => {
		into[key] = el
		return () => {
			if (into[key] === el) delete into[key]
		}
	}

	/** A jump from the sidebar: in the drawer it closes, so the page shows. */
	function went(): void {
		if (sidebar.drawer) onclose()
	}

	function tabKey(e: KeyboardEvent): void {
		const at = tabs.findIndex((tab) => tab.id === active)
		const to = e.key === 'ArrowRight' ? at + 1 : e.key === 'ArrowLeft' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null
		if (to === null) return
		e.preventDefault()
		const next = tabs[(to + tabs.length) % tabs.length]
		sidebar.showTab(next.id)
		tabButtons[next.id]?.focus()
	}

	// The drawer takes the keyboard focus when it opens, so Escape and the arrows work at once.
	$effect(() => {
		if (!sidebar.drawer || !sidebar.open) return
		untrack(() => tabButtons[active]?.focus())
	})

	// The Outline tab reads the outline the first time it is shown.
	$effect(() => {
		if (active !== 'outline' || sidebar.outline) return
		sidebar.outline = source.outline().catch((error: unknown) => {
			// RECOVER: the tab says the outline couldn't be read; the rest of the sidebar works.
			console.error('[Oxidian] PDF sidebar: could not read the outline', error)
			return null
		})
	})

	/** Mounts a registered tab's content once; its cleanup runs when the panel goes. */
	const mountTab = (id: string) => (el: HTMLElement) => {
		const tab = untrack(() => source.registry.tabs.find((other) => other.id === id))
		return tab ? untrack(() => tab.mount(el, source)) : undefined
	}

	/*
		Resizing: drag the right edge, or focus it and press the arrows. The width is stored when the drag ends,
		not on every pixel.
	*/
	let drag: { x: number; width: number } | null = null

	function resizeDown(e: PointerEvent): void {
		if (e.button !== 0) return
		e.preventDefault()
		;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
		drag = { x: e.clientX, width: sidebar.width }
	}

	function resizeMove(e: PointerEvent): void {
		if (drag) sidebar.width = clampWidth(drag.width + e.clientX - drag.x)
	}

	function resizeUp(): void {
		if (!drag) return
		const changed = drag.width !== sidebar.width
		drag = null
		if (changed) onwidthchange(sidebar.width)
	}

	function resizeKey(e: KeyboardEvent): void {
		const by = e.key === 'ArrowRight' ? 16 : e.key === 'ArrowLeft' ? -16 : 0
		if (!by) return
		e.preventDefault()
		sidebar.width = clampWidth(sidebar.width + by)
		onwidthchange(sidebar.width)
	}
</script>

{#if sidebar.drawer && sidebar.open}
	<!-- (The scrim is a pointer target only: Escape closes the drawer from the keyboard.) -->
	<div class="oxidian-pdf-sidebar-scrim" aria-hidden="true" onclick={onclose}></div>
{/if}

<!-- (Escape closes the drawer from anywhere inside it.) -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
	class={['oxidian-pdf-sidebar', { 'is-drawer': sidebar.drawer, 'is-wide': wide }]}
	role="complementary"
	aria-labelledby={labelId}
	hidden={!sidebar.open}
	style:--oxidian-pdf-sidebar-width={`${sidebar.width}px`}
	onkeydown={(e) => {
		if (e.key === 'Escape' && sidebar.drawer) {
			e.preventDefault()
			onclose()
		}
	}}
>
	<span id={labelId} class="oxidian-drawing-sr-only">PDF sidebar</span>
	<div class="oxidian-pdf-sidebar-toolbar">
		<div class="oxidian-pdf-sidebar-tabs" role="tablist" aria-labelledby={labelId} tabindex="-1" onkeydown={tabKey}>
			{#each tabs as tab (tab.id)}
				<button
					type="button"
					role="tab"
					id={tabId(tab.id)}
					class={['clickable-icon', { 'is-active': active === tab.id }]}
					aria-label={tab.label}
					aria-selected={active === tab.id}
					aria-controls={panelId(tab.id)}
					tabindex={active === tab.id ? 0 : -1}
					onclick={() => sidebar.showTab(tab.id)}
					{@attach icon(tab.icon)}
					{@attach keep(tabButtons, tab.id)}
				></button>
			{/each}
		</div>
		<button type="button" class="clickable-icon" aria-label="Hide sidebar" onclick={onclose} {@attach icon('lucide-panel-left-close')}></button>
	</div>

	<!-- Pages stays mounted when hidden, so its scroll position and thumbnails survive a tab switch. -->
	<div class="oxidian-pdf-sidebar-panel" role="tabpanel" id={panelId('pages')} aria-labelledby={tabId('pages')} hidden={active !== 'pages'}>
		<PagesTab {source} {sidebar} {thumbnails} {went} />
	</div>
	{#if active === 'outline'}
		<div class="oxidian-pdf-sidebar-panel" role="tabpanel" id={panelId('outline')} aria-labelledby={tabId('outline')}>
			<OutlineTab {source} {sidebar} {went} />
		</div>
	{:else if active === 'bookmarks'}
		<div class="oxidian-pdf-sidebar-panel" role="tabpanel" id={panelId('bookmarks')} aria-labelledby={tabId('bookmarks')}>
			<BookmarksTab {source} {went} />
		</div>
	{:else if active === 'notes'}
		<div class="oxidian-pdf-sidebar-panel" role="tabpanel" id={panelId('notes')} aria-labelledby={tabId('notes')}>
			<NotesTab {source} {sidebar} {went} />
		</div>
	{/if}
	{#each source.registry.tabs as tab (tab.id)}
		{#if sidebar.visited.has(tab.id) || active === tab.id}
			<div class="oxidian-pdf-sidebar-panel" role="tabpanel" id={panelId(tab.id)} aria-labelledby={tabId(tab.id)} hidden={active !== tab.id} {@attach mountTab(tab.id)}></div>
		{/if}
	{/each}

	<!-- (A focusable separator is a splitter, an interactive widget, which the checker doesn't know.) -->
	<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
	<div
		class="oxidian-pdf-sidebar-resize"
		role="separator"
		aria-orientation="vertical"
		aria-label="Resize sidebar"
		aria-valuenow={sidebar.width}
		aria-valuemin={minWidth}
		aria-valuemax={maxWidth}
		tabindex="0"
		onpointerdown={resizeDown}
		onpointermove={resizeMove}
		onpointerup={resizeUp}
		onpointercancel={resizeUp}
		onkeydown={resizeKey}
	></div>
</div>
