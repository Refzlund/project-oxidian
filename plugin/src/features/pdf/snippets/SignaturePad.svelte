<!--
	A pad to sign on, with a mouse, a finger or a pen: strokes, *Undo* and *Clear*. Markup and pointers only; what a
	stroke becomes is `pad-ink.ts`.
-->
<script lang="ts">
	import type { StrokeElement } from '@oxidian/drawing/model'
	import { PalmRejection, pressureOf, strokePath } from '../../drawings/pen'
	import { padStroke, type PadStroke } from './pad-ink'

	let { strokes, onchange }: { strokes: readonly StrokeElement[]; onchange: (strokes: StrokeElement[]) => void } = $props()

	const palm = new PalmRejection()
	/** The stroke being drawn, and the pointer drawing it. (Raw: replaced point by point, never watched inside.) */
	let live: (PadStroke & { pointer: number }) | null = $state.raw(null)
	const liveStroke = $derived.by(() => live && padStroke(live, 'live'))

	/** The points of an event (all those since the last one), on the pad. */
	function pointsOf(e: PointerEvent, pad: Element) {
		const box = pad.getBoundingClientRect()
		const events = e.getCoalescedEvents?.() ?? []
		return (events.length ? events : [e]).map((ev) => ({ point: [ev.clientX - box.left, ev.clientY - box.top, pressureOf(ev) ?? 0.5] as [number, number, number], time: ev.timeStamp }))
	}

	function down(e: PointerEvent) {
		const role = palm.down(e.pointerId, e.pointerType)
		if (e.button !== 0 || live || role !== 'tool') return
		e.preventDefault()
		const pad = e.currentTarget as Element
		pad.setPointerCapture(e.pointerId)
		const [{ point, time }] = pointsOf(e, pad)
		live = { pointer: e.pointerId, points: [point], times: [time], pressure: pressureOf(e) !== null }
	}

	function move(e: PointerEvent) {
		if (!live || e.pointerId !== live.pointer) return
		const points = [...live.points]
		const times = [...live.times]
		for (const { point, time } of pointsOf(e, e.currentTarget as Element)) {
			const last = points[points.length - 1]
			// (Points closer than a quarter pixel add nothing but weight.)
			if (Math.hypot(point[0] - last[0], point[1] - last[1]) < 0.25) continue
			points.push(point)
			times.push(time)
		}
		live = { ...live, points, times }
	}

	function up(e: PointerEvent) {
		palm.up(e.pointerId)
		if (!live || e.pointerId !== live.pointer) return
		const { pointer: _, ...drawn } = live
		live = null
		onchange([...strokes, padStroke(drawn)])
	}

	function cancel(e: PointerEvent) {
		palm.up(e.pointerId)
		if (live?.pointer === e.pointerId) live = null
	}
</script>

<div class="oxidian-pdf-signature-pad">
	<svg class="oxidian-pdf-signature-canvas" role="img" aria-label="Sign here" onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={cancel}>
		{#each strokes as stroke (stroke.id)}
			<path d={strokePath(stroke)} transform={`translate(${stroke.x} ${stroke.y})`} />
		{/each}
		{#if liveStroke}
			<path d={strokePath(liveStroke, false)} transform={`translate(${liveStroke.x} ${liveStroke.y})`} />
		{/if}
	</svg>
	{#if !strokes.length && !live}
		<span class="oxidian-pdf-signature-hint" aria-hidden="true">Sign here with a mouse, a finger or a pen</span>
	{/if}
	<div class="oxidian-pdf-signature-undo">
		<button disabled={!strokes.length} onclick={() => onchange(strokes.slice(0, -1))}>Undo</button>
		<button disabled={!strokes.length} onclick={() => onchange([])}>Clear</button>
	</div>
</div>
