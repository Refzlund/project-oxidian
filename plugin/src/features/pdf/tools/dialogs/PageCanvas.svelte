<!--
	One page of a PDF drawn to fit a box: a thumbnail in the organise grid, the preview in crop, page
	numbers and watermark. It draws when it first scrolls into view, so a 1,000-page grid stays quick.
-->
<script lang="ts">
	import type { PdfDocument } from '../../render/pdfjs-types'
	import { fitScale, renderPage, type RenderedPage } from '../pdfjs-pages'

	interface Props {
		doc: PdfDocument
		/** 1-based. */
		page: number
		/** The box the page fits in, in CSS pixels. */
		width: number
		height: number
		/** Turned clockwise beyond the page's own turn. */
		turn?: number
		/** The PDF's vault path: its annotations (the PDF's own and the companion note's) are drawn too. */
		path?: string
		/** Told the drawn page (its canvas and viewport) and the scale, in CSS pixels per point. */
		onrendered?: (rendered: RenderedPage, scale: number) => void
	}

	let { doc, page, width, height, turn = 0, path, onrendered }: Props = $props()

	let host: HTMLDivElement
	let visible = $state(false)
	let failed = $state(false)

	$effect(() => {
		const observer = new IntersectionObserver((entries) => {
			if (entries.some((entry) => entry.isIntersecting)) {
				visible = true
				observer.disconnect()
			}
		})
		observer.observe(host)
		return () => observer.disconnect()
	})

	$effect(() => {
		if (!visible) return
		let cancelled = false
		const ratio = window.devicePixelRatio || 1
		void (async () => {
			try {
				const first = await doc.getPage(page)
				const shown = first.getViewport({ scale: 1, rotation: (first.rotate + turn) % 360 })
				const scale = fitScale({ w: shown.width, h: shown.height }, { width, height })
				const rendered = await renderPage(doc, page, { scale: scale * ratio, turn, ...(path ? { annotations: true, path } : {}) })
				if (cancelled) return
				const cssWidth = `${Math.round(shown.width * scale)}px`
				const cssHeight = `${Math.round(shown.height * scale)}px`
				rendered.canvas.style.width = cssWidth
				rendered.canvas.style.height = cssHeight
				// Drawn, the box shrinks to the page, so what is laid over it (labels, a crop box) is placed on the paper.
				host.style.width = cssWidth
				host.style.height = cssHeight
				host.replaceChildren(rendered.canvas)
				failed = false
				onrendered?.(rendered, scale)
			} catch (error) {
				if (cancelled) return
				// A page that can't be drawn shows as an empty box; the tool can still work on it.
				console.error(`[Oxidian] PDF tools: page ${page} couldn’t be drawn`, error)
				failed = true
			}
		})()
		return () => (cancelled = true)
	})
</script>

<div class={['oxidian-pdf-tool-page', { 'is-failed': failed }]} style:width="{width}px" style:height="{height}px" bind:this={host}></div>
