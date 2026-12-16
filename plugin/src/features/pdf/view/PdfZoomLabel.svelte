<!--
	The zoom (in the view's top-left column, `controls-place.ts`; an embed's top centre), as people count it for a PDF: 100% is actual size (96 dpi, a point
	being 1/72 inch), not one world unit per pixel as the editor's own label counts. Click for 100%, right-click
	(or long-press, or Shift+F10) for fits. It stands in for the editor's label, which the PDF view hides.
-->
<script lang="ts">
	import { longPressMenu } from '../../../shared/long-press'
	import type { PdfControls } from './controls.svelte'

	let { controls }: { controls: PdfControls } = $props()

	const percent = $derived(Math.round(controls.zoom * 100))
</script>

<button type="button" class="oxidian-drawing-zoom-level oxidian-pdf-zoom-level" aria-label={`${percent}% of actual size, reset to 100% (right-click or Shift+F10 for fits)`} onclick={() => controls.actions.actualSize()} oncontextmenu={(e) => controls.actions.zoomMenu(e)} {@attach longPressMenu({ accepts: (e) => e.pointerType === 'touch' || e.pointerType === 'pen' })}>{percent}%</button>
