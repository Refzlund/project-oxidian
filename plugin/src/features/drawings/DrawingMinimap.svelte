<!--
	The minimap (`minimap.ts`): the whole drawing small, in the editor's bottom-right corner, each element as the
	box it takes up and the view as an accent outline. A press centres the view where it lands; dragging the view's
	outline moves it by where it was grabbed. Arrow keys on the focused map pan by a quarter of a screen (Shift: a
	whole one), so it can be used without a pointer.
-->
<script lang="ts">
	import { setIcon } from 'obsidian'
	import type { Point } from './geometry'
	import type { DrawingElement } from './model'
	import {
		boxesPath,
		cameraCentredOn,
		cameraPannedBy,
		contentOf,
		minimapFit,
		minimapPadding,
		minimapShapes,
		minimapSize,
		rectToMap,
		toWorld,
		viewOf,
		type MinimapFit
	} from './minimap'
	import type { DrawingCamera } from './session.svelte'

	interface Props {
		/** The drawing's elements as shown (comment pins among them are left out). */
		elements: readonly DrawingElement[]
		/** The editor's camera: what's in view. */
		camera: DrawingCamera
		/** The editor's size in CSS pixels. */
		size: { w: number; h: number }
		/** Moves the camera (zoom unchanged): called for every step of a press or drag, and for an arrow key. */
		move(camera: DrawingCamera): void
		/** Hides the map; without it the map has no close button and Escape on it does nothing. */
		close?(): void
		/** The wheel over the map, for a parent that wants it to pan or zoom as over the canvas; left alone without it. */
		onwheel?(event: WheelEvent): void
	}

	let { elements, camera, size, move, close, onwheel }: Props = $props()

	const view = $derived(viewOf(camera, size))
	const content = $derived(contentOf(elements))
	const fit = $derived(minimapFit(content, view, minimapSize, minimapPadding))
	const shapes = $derived(minimapShapes(elements, fit))
	const framesPath = $derived(boxesPath(shapes.filter((s) => s.frame)))
	const fillsPath = $derived(boxesPath(shapes.filter((s) => !s.frame)))
	const viewBox = $derived(rectToMap(view, fit))

	/**
	 * A press being dragged: the fit as it began (held, as the fit follows the view and would rescale the map
	 * under the pointer), and where in the view it was grabbed (world, from the view's centre; zero for a press
	 * outside the view, which centres the view on the pointer).
	 */
	let drag: { fit: MinimapFit; grab: Point } | null = null

	/** Where a pointer event is on the map, in map pixels (the map may be drawn at another size than its own). */
	function mapPoint(e: PointerEvent, map: Element): Point {
		const box = map.getBoundingClientRect()
		const sx = box.width > 0 ? minimapSize.w / box.width : 1
		const sy = box.height > 0 ? minimapSize.h / box.height : 1
		return { x: (e.clientX - box.left) * sx, y: (e.clientY - box.top) * sy }
	}

	/** Moves the view so its centre is at `world` less the grab. */
	function centreOn(world: Point, grab: Point) {
		move(cameraCentredOn({ x: world.x - grab.x, y: world.y - grab.y }, camera, size))
	}

	function onPointerDown(e: PointerEvent) {
		if (e.button !== 0) return
		e.preventDefault()
		const map = e.currentTarget as Element
		const at = mapPoint(e, map)
		const world = toWorld(at, fit)
		const onView = at.x >= viewBox.x && at.x <= viewBox.x + viewBox.w && at.y >= viewBox.y && at.y <= viewBox.y + viewBox.h
		const grab = onView ? { x: world.x - (view.x + view.w / 2), y: world.y - (view.y + view.h / 2) } : { x: 0, y: 0 }
		drag = { fit, grab }
		map.setPointerCapture?.(e.pointerId)
		if (!onView) centreOn(world, grab)
	}

	function onPointerMove(e: PointerEvent) {
		if (!drag) return
		centreOn(toWorld(mapPoint(e, e.currentTarget as Element), drag.fit), drag.grab)
	}

	function onPointerUp() {
		drag = null
	}

	/** Arrow keys pan by a quarter of the view (Shift: a whole view); Escape closes. Handled keys go no further. */
	function onKeyDown(e: KeyboardEvent) {
		const step = e.shiftKey ? 1 : 0.25
		const by: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }
		const pan = by[e.key]
		if (pan) move(cameraPannedBy(camera, size, pan[0], pan[1]))
		else if (e.key === 'Escape' && close) close()
		else return
		e.preventDefault()
		e.stopPropagation()
	}
</script>

<div class="oxidian-drawing-minimap">
	<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (a surface to press anywhere on and pan with the arrow keys has no ARIA widget role; `application` passes a screen reader's keys through to it) -->
	<svg
		class="oxidian-drawing-minimap-map"
		width={minimapSize.w}
		height={minimapSize.h}
		viewBox={`0 0 ${minimapSize.w} ${minimapSize.h}`}
		role="application"
		aria-label="Minimap: press to move the view there, or use the arrow keys"
		tabindex="0"
		onpointerdown={onPointerDown}
		onpointermove={onPointerMove}
		onpointerup={onPointerUp}
		onpointercancel={onPointerUp}
		onlostpointercapture={onPointerUp}
		onkeydown={onKeyDown}
		{onwheel}
	>
		<path class="oxidian-drawing-minimap-shapes" d={fillsPath} />
		<path class="oxidian-drawing-minimap-frames" d={framesPath} />
		<rect class="oxidian-drawing-minimap-view" x={viewBox.x} y={viewBox.y} width={viewBox.w} height={viewBox.h} rx="2" />
	</svg>
	{#if close}
		<button class="oxidian-drawing-minimap-close clickable-icon" type="button" aria-label="Hide minimap" onclick={() => close?.()} {@attach (button: HTMLElement) => setIcon(button, 'lucide-x')}></button>
	{/if}
</div>

<style>
	.oxidian-drawing-minimap {
		position: absolute;
		right: 16px;
		bottom: 16px;
		z-index: 2;
		width: 200px;
		height: 140px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		border-radius: var(--radius-m);
		box-shadow: var(--shadow-s);
		overflow: hidden;
	}

	.oxidian-drawing-minimap-map {
		display: block;
		cursor: pointer;
		touch-action: none;
	}

	.oxidian-drawing-minimap-map:focus-visible {
		outline: 2px solid var(--interactive-accent);
		outline-offset: -2px;
	}

	.oxidian-drawing-minimap-shapes {
		fill: var(--text-muted);
		fill-opacity: 0.35;
	}

	.oxidian-drawing-minimap-frames {
		fill: none;
		stroke: var(--text-muted);
		stroke-width: 1;
	}

	.oxidian-drawing-minimap-view {
		fill: var(--interactive-accent);
		fill-opacity: 0.08;
		stroke: var(--interactive-accent);
		stroke-width: 1.5;
		cursor: grab;
	}

	.oxidian-drawing-minimap-close {
		position: absolute;
		top: 2px;
		right: 2px;
		padding: 2px;
		background: var(--background-primary);
		--icon-size: 14px;
	}

	/* (Shown on hover or focus only, so it doesn't sit over the drawing's corner all the time; always on a touch
	   screen, which has no hover to bring it up.) */
	@media (hover: hover) {
		.oxidian-drawing-minimap:not(:hover, :focus-within) .oxidian-drawing-minimap-close {
			opacity: 0;
		}
	}
</style>
