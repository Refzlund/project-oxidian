<!--
	Scrollbars at the editor's right and bottom edges, for a host that asks for them (`DrawingHost.scrollBounds`,
	a PDF's pages): dragging a thumb pans, a click beside it pages by a screen, and a bar hides while its axis
	fits (`scrollbars.ts`). They sit beside the canvas, so their presses never reach a tool.
-->
<script lang="ts">
	import type { DrawingCamera } from './session.svelte'
	import { cameraAt, pagedViewStart, scrollState, viewStartAt, type ScrollAxis, type WorldBox } from './scrollbars'

	interface Props {
		camera: DrawingCamera
		/** The editor's size in CSS pixels. */
		size: { w: number; h: number }
		/** The content's world box; null shows no bars. */
		bounds: WorldBox | null
		/** Moves the camera (zoom unchanged). */
		move(camera: DrawingCamera): void
		/** The wheel over a bar, so it pans as over the canvas. */
		onwheel?(event: WheelEvent): void
	}

	let { camera, size, bounds, move, onwheel }: Props = $props()

	const bars = $derived(scrollState(camera, size, bounds))
	const axes = $derived(
		(['vertical', 'horizontal'] as const).flatMap((name) => {
			const axis = bars[name]
			return axis ? [{ name, axis }] : []
		})
	)

	/** A thumb being dragged: the axis as it began (its range held), and where the pointer and thumb started. */
	let drag: { name: 'horizontal' | 'vertical'; axis: ScrollAxis; from: number; track: number } | null = null

	/** The pointer's position along a bar's axis. */
	const along = (name: 'horizontal' | 'vertical', e: PointerEvent) => (name === 'horizontal' ? e.clientX : e.clientY)

	function onTrackDown(e: PointerEvent, name: 'horizontal' | 'vertical', axis: ScrollAxis) {
		if (e.button !== 0) return
		e.preventDefault()
		const track = e.currentTarget as HTMLElement
		const box = track.getBoundingClientRect()
		const length = name === 'horizontal' ? box.width : box.height
		if (length <= 0) return
		const at = (along(name, e) - (name === 'horizontal' ? box.left : box.top)) / length
		if ((e.target as HTMLElement).closest('.oxidian-drawing-scroll-thumb')) {
			track.setPointerCapture(e.pointerId)
			drag = { name, axis, from: along(name, e), track: length }
		} else {
			move(cameraAt(camera, name, pagedViewStart(axis, at)))
		}
	}

	function onTrackMove(e: PointerEvent) {
		if (!drag) return
		const start = drag.axis.start + (along(drag.name, e) - drag.from) / drag.track
		move(cameraAt(camera, drag.name, viewStartAt(drag.axis, start)))
	}

	function onTrackUp() {
		drag = null
	}
</script>

{#each axes as { name, axis } (name)}
	<div
		class={['oxidian-drawing-scrollbar', `is-${name}`, { 'has-both': axes.length === 2 }]}
		role="presentation"
		onpointerdown={(e) => onTrackDown(e, name, axis)}
		onpointermove={onTrackMove}
		onpointerup={onTrackUp}
		onpointercancel={onTrackUp}
		onlostpointercapture={onTrackUp}
		{onwheel}
	>
		<div
			class="oxidian-drawing-scroll-thumb"
			style:top={name === 'vertical' ? `${axis.start * 100}%` : undefined}
			style:height={name === 'vertical' ? `${axis.size * 100}%` : undefined}
			style:left={name === 'horizontal' ? `${axis.start * 100}%` : undefined}
			style:width={name === 'horizontal' ? `${axis.size * 100}%` : undefined}
		></div>
	</div>
{/each}
