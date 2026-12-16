<!--
	The Pages tab: every page as a thumbnail with its number in a badge, the current page outlined and kept
	in sight. A virtual list (`virtual-window.ts`): only rows near the scroll position exist, so 1000 pages
	scroll as smoothly as ten. Click, Shift-click and Ctrl/Cmd-click select (`selection.ts`); right-click or a
	long-press opens the page menu, built from the registry. Dragging pages (the selection, or the page under
	the pointer), or Alt+Up/Down, moves them through the registry's page mover, which organising registers:
	the move is collected in *Organise pages* (`page-moves.ts`). Rows aren't dragged on phones, where a press is
	the menu. A drag carries only a private type (`list-drag.ts`): dropped on a note, a page inserts nothing.

	→ KEY: the list is one focusable listbox with `aria-activedescendant`, not a focus per row, because a row
	  scrolled away no longer exists to hold the focus.
-->
<script lang="ts">
	import { Menu, Notice, Platform } from 'obsidian'
	import { untrack } from 'svelte'
	import { longPressMenu } from '../../../../shared/long-press'
	import { droppedRows, isListDrag, startListDrag, whenDragsEnd } from './list-drag'
	import PageThumb from './PageThumb.svelte'
	import { droppedPages, movedPages, nudgePlace } from './page-moves'
	import type { PageMenuItem, PagePlace } from './registry.svelte'
	import { clampSelection, focusSelect, moveFocus, select, selectForMenu } from './selection'
	import type { SidebarState } from './sidebar-state.svelte'
	import type { SidebarSource } from './source'
	import type { ThumbnailCache } from './thumbnails'
	import { renderWidth, rowOffsets, scrollToReveal, visibleRows } from './virtual-window'

	let {
		source,
		sidebar,
		thumbnails,
		went
	}: {
		source: SidebarSource
		sidebar: SidebarState
		thumbnails: ThumbnailCache<HTMLCanvasElement>
		/** Called after a jump to a page. */
		went: () => void
	} = $props()

	const uid = $props.id()
	const labelId = `${uid}-label`
	const optionId = (page: number) => `${uid}-page-${page}`

	/** Space around each thumbnail, in CSS pixels: the badge and the current page's outline fit inside it. */
	const padX = 14
	const padY = 6

	let scroller: HTMLElement | null = $state(null)
	let scrollTop = $state(0)
	let viewport = $state(0)
	let columnWidth = $state(0)
	let focused = $state(false)

	const count = $derived(source.pageCount)
	const thumbWidth = $derived(Math.max(40, columnWidth - 2 * padX))
	const drawWidth = $derived(renderWidth(thumbWidth))
	const offsets = $derived(rowOffsets(count, (i) => Math.round(thumbWidth * source.pageAspect(i + 1)) + 2 * padY))
	const range = $derived(visibleRows(offsets, scrollTop, viewport, 4))
	const rows = $derived(Array.from({ length: range.to - range.from }, (_, i) => range.from + i + 1))
	const selected = $derived(new Set(sidebar.selection.pages))
	const shown = $derived(viewport > 0)
	/** About a screenful of pages, for PageUp/PageDown. */
	const pageStep = $derived(Math.max(1, range.to - range.from - 8))
	/** What moves dragged pages (organising's, registered when the PDF tools load); none: no dragging, no Alt+Up/Down. */
	const mover = $derived(source.registry.pageMover)
	const canDrag = $derived(!!mover && !Platform.isMobile)
	/**
	 * The pages being dragged from this list, and the row and half where they'd land: only what the rows show. A
	 * drop moves what its own data carries.
	 */
	let dragging = $state<number[] | null>(null)
	let dropAt = $state<{ page: number; lower: boolean } | null>(null)

	const label = (page: number) => source.pageLabel?.(page) ?? String(page)

	// Pages deleted elsewhere leave the selection.
	$effect(() => {
		const pages = count
		untrack(() => {
			sidebar.selection = clampSelection(sidebar.selection, pages)
			sidebar.focusPage = Math.max(1, Math.min(pages, sidebar.focusPage))
		})
	})

	// The current page stays in sight, and takes the keyboard focus unless the list has it; also when the tab
	// is shown again.
	$effect(() => {
		const page = source.currentPage
		if (!shown) return
		untrack(() => {
			reveal(page)
			if (!focused) sidebar.focusPage = page
		})
	})

	/** Scrolls just enough to show a page's row. */
	function reveal(page: number): void {
		if (!scroller) return
		const to = scrollToReveal(offsets, page - 1, scroller.scrollTop, viewport, padY)
		if (to !== null) scroller.scrollTop = to
	}

	/*
		Thumbnails draw only when their row is near the viewport. One observer serves every row; rows that
		mount before it exists are picked up when it is made.
	*/
	const watchers = new Map<Element, (isNear: boolean) => void>()
	let observer: IntersectionObserver | null = null

	$effect(() => {
		if (!scroller) return
		const made = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) watchers.get(entry.target)?.(entry.isIntersecting)
			},
			{ root: scroller, rootMargin: '200px 0px' }
		)
		observer = made
		for (const el of watchers.keys()) made.observe(el)
		return () => {
			made.disconnect()
			observer = null
		}
	})

	/** Watches a row's thumbnail for coming near the viewport. */
	function watch(el: Element, near: (isNear: boolean) => void): () => void {
		watchers.set(el, near)
		observer?.observe(el)
		return () => {
			watchers.delete(el)
			observer?.unobserve(el)
		}
	}

	/** Goes to a page. */
	function go(page: number): void {
		source.goTo(page)
		went()
	}

	/** Ctrl on Windows and Linux, Cmd on macOS. */
	const modKey = (e: MouseEvent | KeyboardEvent) => (Platform.isMacOS ? e.metaKey : e.ctrlKey)

	function click(e: MouseEvent, page: number): void {
		const range = e.shiftKey
		const toggle = modKey(e)
		sidebar.selection = select(sidebar.selection, page, { range, toggle })
		sidebar.focusPage = page
		if (!range && !toggle) go(page)
	}

	function keydown(e: KeyboardEvent): void {
		const from = sidebar.focusPage
		if (mover && e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
			e.preventDefault()
			const pages = movedPages(sidebar.selection, from)
			const place = nudgePlace(pages, e.key === 'ArrowUp' ? -1 : 1, count)
			if (place) movePages(pages, place)
			return
		}
		const to = moveFocus(e.key, from, count, pageStep)
		if (to !== null) {
			e.preventDefault()
			sidebar.selection = focusSelect(sidebar.selection, from, to, e.shiftKey)
			sidebar.focusPage = to
			reveal(to)
			return
		}
		if (e.key === 'Enter') {
			sidebar.selection = select(sidebar.selection, from)
			go(from)
		} else if (e.key === ' ') {
			sidebar.selection = select(sidebar.selection, from, { toggle: true })
		} else if (modKey(e) && e.key.toLowerCase() === 'a') {
			sidebar.selection = { pages: Array.from({ length: count }, (_, i) => i + 1), anchor: 1 }
		} else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
			const row = scroller?.querySelector(`#${CSS.escape(optionId(from))}`)?.getBoundingClientRect()
			openMenu(from, (menu) => menu.showAtPosition({ x: row ? row.left + row.width / 2 : 0, y: row ? row.top + row.height / 2 : 0 }, scroller?.ownerDocument))
		} else return
		e.preventDefault()
	}

	/**
	 * Moves pages next to a page through the page mover, telling the person when it fails. (A move that leaves
	 * them where they are collects nothing: the grid, which may already hold other changes, decides that.)
	 */
	function movePages(pages: readonly number[], place: PagePlace): void {
		const moving = mover
		if (!moving) return
		Promise.resolve()
			.then(() => moving.move(pages, place, source, { showTab: (id) => sidebar.showTab(id) }))
			.catch((error: unknown) => {
				// REPORT: a drop or a key is a boundary.
				console.error('[Oxidian] PDF sidebar: moving pages failed', error)
				new Notice('Oxidian: moving pages failed. See the console for details.')
			})
	}

	/** Whether a drag event is over the lower half of its row. */
	const lowerHalf = (e: DragEvent) => {
		const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
		return e.clientY > rect.top + rect.height / 2
	}

	/** Starts dragging a row: the selection when the row is in it, else the row's page alone (then selected). */
	function dragStart(e: DragEvent, page: number): void {
		sidebar.selection = selectForMenu(sidebar.selection, page)
		sidebar.focusPage = page
		dragging = movedPages(sidebar.selection, page)
		dropAt = null
		if (e.dataTransfer) startListDrag(e.dataTransfer, uid, dragging)
	}

	/** Shows where the pages would land; only pages dragged from this list are taken. */
	function dragOver(e: DragEvent, page: number): void {
		if (!dragging || !isListDrag(e.dataTransfer)) return
		e.preventDefault()
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
		dropAt = { page, lower: lowerHalf(e) }
	}

	/** Drops the dragged pages next to the row's page: before it on its upper half, after it on its lower. */
	function drop(e: DragEvent, page: number): void {
		const pages = droppedPages(droppedRows(e.dataTransfer, uid), count)
		if (!pages.length) return
		e.preventDefault()
		dragging = null
		dropAt = null
		movePages(pages, { page, after: lowerHalf(e) })
	}

	/** Ends this list's drag when any drag ends, is dropped anywhere, or another starts (`whenDragsEnd`). */
	const endDrags = (el: HTMLElement) =>
		whenDragsEnd(el.ownerDocument, () => {
			dragging = null
			dropAt = null
		})

	/** Runs a menu item, telling the person when it fails. */
	function run(item: PageMenuItem, pages: readonly number[]): void {
		Promise.resolve()
			.then(() => item.run(pages, source, { showTab: (id) => sidebar.showTab(id) }))
			.catch((error: unknown) => {
				// REPORT: a menu click is a boundary.
				console.error(`[Oxidian] PDF sidebar: the page menu's "${item.id}" failed`, error)
				new Notice(`Oxidian: ${typeof item.label === 'string' ? item.label : item.id} failed. See the console for details.`)
			})
	}

	/** Opens the page menu for a page (and the selection, when it is in it). */
	function openMenu(page: number, show: (menu: Menu) => void): void {
		sidebar.selection = selectForMenu(sidebar.selection, page)
		sidebar.focusPage = page
		const pages = sidebar.selection.pages
		const menu = new Menu()
		if (pages.length === 1) {
			menu.addItem((item) => item.setTitle('Go to page').setIcon('lucide-arrow-right').setSection('go').onClick(() => go(page)))
			menu.addItem((item) => item.setTitle('Bookmark page').setIcon('lucide-bookmark-plus').setSection('go').onClick(() => source.addBookmark(page)))
		}
		for (const entry of source.registry.menuItems) {
			if (entry.when && !entry.when(pages, source)) continue
			const title = typeof entry.label === 'string' ? entry.label : entry.label(pages)
			menu.addItem((item) => {
				item.setTitle(title).setIcon(entry.icon).onClick(() => run(entry, pages))
				if (entry.section) item.setSection(entry.section)
			})
		}
		show(menu)
	}
</script>

<span id={labelId} class="oxidian-drawing-sr-only">Pages</span>
<div
	bind:this={scroller}
	class="oxidian-pdf-sidebar-pages"
	role="listbox"
	aria-labelledby={labelId}
	aria-multiselectable="true"
	aria-activedescendant={count ? optionId(sidebar.focusPage) : undefined}
	aria-keyshortcuts={mover ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
	tabindex="0"
	bind:clientHeight={viewport}
	bind:clientWidth={columnWidth}
	onscroll={(e) => (scrollTop = e.currentTarget.scrollTop)}
	onfocus={() => (focused = true)}
	onblur={() => (focused = false)}
	onkeydown={keydown}
	ondragleave={(e) => {
		// Out of the list: no line shows where the pages would land.
		if (!scroller?.contains(e.relatedTarget as Node | null)) dropAt = null
	}}
	{@attach longPressMenu()}
	{@attach endDrags}
>
	<div class="oxidian-pdf-sidebar-sizer" role="none" style:height={`${offsets[count]}px`}>
		{#each rows as page (page)}
			<!-- (The listbox holds the focus and handles the keys for all its options, through aria-activedescendant;
			     a tabindex here would let a click focus the row instead.) -->
			<!-- svelte-ignore a11y_click_events_have_key_events, a11y_interactive_supports_focus -->
			<div
				id={optionId(page)}
				class={[
					'oxidian-pdf-sidebar-page',
					{
						'is-current': page === source.currentPage,
						'is-selected': selected.has(page),
						'is-focused': page === sidebar.focusPage,
						'is-dragging': dragging?.includes(page),
						'is-drop-before': dropAt?.page === page && !dropAt.lower,
						'is-drop-after': dropAt?.page === page && dropAt.lower
					}
				]}
				role="option"
				draggable={canDrag}
				aria-selected={selected.has(page)}
				aria-current={page === source.currentPage ? 'page' : undefined}
				style:transform={`translateY(${offsets[page - 1]}px)`}
				style:height={`${offsets[page] - offsets[page - 1]}px`}
				onclick={(e) => click(e, page)}
				ondragstart={(e) => dragStart(e, page)}
				ondragover={(e) => dragOver(e, page)}
				ondrop={(e) => drop(e, page)}
				oncontextmenu={(e) => {
					e.preventDefault()
					openMenu(page, (menu) => menu.showAtMouseEvent(e))
				}}
			>
				<div class="oxidian-pdf-sidebar-thumb" style:width={`${thumbWidth}px`}>
					<PageThumb {page} renderAt={drawWidth} {source} cache={thumbnails} {watch} />
					<span class="oxidian-pdf-sidebar-badge"><span class="oxidian-drawing-sr-only">Page </span>{label(page)}</span>
				</div>
			</div>
		{/each}
	</div>
</div>
