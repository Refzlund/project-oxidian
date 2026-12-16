<!--
	A page of the PDF the view shows, drawn by the view itself (its sidebar thumbnail: the page in its look,
	with its annotations), for the organise grid in the sidebar. It draws when it first comes near the
	viewport, and shows a collected turn by turning the picture.
-->
<script lang="ts">
	import type { SidebarSource } from '../../view/sidebar/source'

	interface Props {
		source: SidebarSource
		/** 1-based, as the PDF has it on disk. */
		page: number
		/** Turned clockwise by the collected changes. */
		turn?: number
		/** The thumbnail's width, in CSS pixels. */
		width: number
	}

	let { source, page, turn = 0, width }: Props = $props()

	let failed = $state(false)
	/** Height over width as the view shows the page: a quarter turn fits the turned picture in the same width. */
	const quarter = $derived(turn % 180 !== 0)
	const transform = $derived(turn ? `rotate(${turn}deg)${quarter ? ` scale(${1 / source.pageAspect(page)})` : ''}` : undefined)

	/** Draws the page once its box comes near the viewport. */
	function draw(host: HTMLElement): () => void {
		const canvas = host.doc.createElement('canvas')
		canvas.style.width = `${width}px`
		host.replaceChildren(canvas)
		let gone = false
		const observer = new IntersectionObserver(
			(entries) => {
				if (!entries.some((entry) => entry.isIntersecting)) return
				observer.disconnect()
				source.renderThumbnail(page, canvas, width).catch((error: unknown) => {
					if (gone) return
					// A page that can't be drawn shows as an empty box; it can still be organised.
					console.error(`[Oxidian] PDF tools: page ${page} couldn’t be drawn for the organise grid`, error)
					failed = true
				})
			},
			{ rootMargin: '200px 0px' }
		)
		observer.observe(host)
		return () => {
			gone = true
			observer.disconnect()
			canvas.width = 0
			canvas.height = 0
		}
	}
</script>

<div
	class={['oxidian-pdf-organise-thumb', { 'is-failed': failed }]}
	style:width="{width}px"
	style:min-height="{Math.round(width * source.pageAspect(page))}px"
	style:transform
	{@attach draw}
></div>
