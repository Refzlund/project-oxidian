<!--
	One page's thumbnail in the Pages list: asks the cache for it while the row is near the viewport (the
	list's IntersectionObserver) and shows the page's newest drawing meanwhile, so a resize or a theme change
	never blanks it. The canvas is the cache's own element, moved in here.
-->
<script lang="ts">
	import type { SidebarSource } from './source'
	import type { ThumbnailCache } from './thumbnails'

	let {
		page,
		renderAt,
		source,
		cache,
		watch
	}: {
		/** 1-based page. */
		page: number
		/** The width to draw it at (`renderWidth` of the column), in CSS pixels. */
		renderAt: number
		source: SidebarSource
		cache: ThumbnailCache<HTMLCanvasElement>
		/** Watches an element for coming near the viewport; returns its cleanup. */
		watch: (el: Element, near: (isNear: boolean) => void) => () => void
	} = $props()

	let near = $state(false)
	/** The canvas shown: the newest drawn for this page, until a fresh one arrives. */
	let shown = $state.raw<HTMLCanvasElement | null>(newest())

	/** The page's newest drawing at any width or version, from the cache. */
	function newest(): HTMLCanvasElement | null {
		return cache.latest(page)?.canvas ?? null
	}

	$effect(() => {
		if (!near) return
		const version = source.thumbnailVersion(page)
		return cache.request(page, renderAt, version, (thumbnail) => (shown = thumbnail.canvas))
	})
</script>

<div
	class="oxidian-pdf-sidebar-canvas"
	{@attach (el) => watch(el, (isNear) => (near = isNear))}
	{@attach (el) => {
		if (shown) el.replaceChildren(shown)
		else el.replaceChildren()
	}}
></div>
