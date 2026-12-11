<!--
	The "Write on calendar" screen, after Samsung's: the month's days (events faint behind), the
	writing on them, and a floating toolbar with the pen, the eraser, undo, redo, the lasso and the
	colour. Pinch or Ctrl-scroll zooms (the zoom shows for a moment); two fingers, a pen's resting
	hand, the middle mouse button or plain scrolling move the view.

	Markup and pointer wiring only: what the strokes are and what the gestures do is `InkSession`
	(`writer-session.svelte.ts`); opening, loading and saving is `writer.ts`.

	→ GOTCHA: `touch-action: none` on the stage is what lets one finger draw instead of scrolling the
	  modal, and two fingers pinch here instead of zooming the whole app.
-->
<script lang="ts">
	import { parts, type Day } from '@oxidian/calendar'
	import { setIcon } from 'obsidian'
	import { untrack } from 'svelte'
	import { strokeCss } from '../../../shared/colors'
	import { PalmRejection, pressureOf } from '../../drawings/pen'
	import { inkColors, type InkSession, type InkTool } from './writer-session.svelte'

	interface Props {
		session: InkSession
		/** The month's name and year (or, writing on one day, the day), as the header shows it. */
		title: string
		/** Today, to mark it. */
		today: Day
		/** Saves the writing (and closes the screen when it worked). */
		onSave: () => Promise<void>
		/** Back: closes the screen (asking first when there's unsaved writing). */
		onBack: () => void
		/** Goes a month back (-1) or on (1); null writing on one day. */
		onMonth: ((delta: number) => void) | null
		/** A stroke wasn't kept: its day's note is full. */
		onFull: (day: Day) => void
	}

	let { session, title, today, onSave, onBack, onMonth, onFull }: Props = $props()

	const weekdays = ['M', 'T', 'W', 'T', 'F', 'S', 'S']
	const tools: { tool: InkTool; icon: string; label: string }[] = [
		{ tool: 'pen', icon: 'lucide-pen-line', label: 'Pen' },
		{ tool: 'eraser', icon: 'lucide-eraser', label: 'Eraser' },
		{ tool: 'lasso', icon: 'lucide-lasso', label: 'Lasso: select and move writing' }
	]

	/** Draws an Obsidian icon into the element. */
	const icon = (name: string) => (el: HTMLElement) => setIcon(el, name)

	let stage = $state<HTMLDivElement>()
	let stageWidth = $state(0)
	let stageHeight = $state(0)
	let saving = $state(false)
	let palette = $state(false)
	let zoomShown = $state(false)

	// Untracked: laying out reads and sets the camera, which must not make this run again.
	$effect(() => {
		const w = stageWidth
		const h = stageHeight
		untrack(() => session.layout(w, h))
	})

	// The zoom shows for a moment after it changes, as Samsung's does.
	let firstZoom = true
	$effect(() => {
		void session.zoom
		if (firstZoom) {
			firstZoom = false
			return
		}
		zoomShown = true
		const timer = window.setTimeout(() => (zoomShown = false), 900)
		return () => window.clearTimeout(timer)
	})

	/*
		──────────────────────────────
		           Pointers
		──────────────────────────────
	*/

	const palm = new PalmRejection()
	/** Pointers down on the stage, where they are now (stage pixels). */
	const pointers = new Map<number, { x: number; y: number; type: string }>()
	/** What the pointers are doing. */
	let mode: 'tool' | 'pan' | 'pinch' | null = null
	/** Where the eraser's circle is drawn (CSS pixels in the stage): the pointer, while it hovers or erases. */
	let eraserAt = $state<[number, number] | null>(null)
	/** A touch is moving the view (two fingers, or a resting hand), so the circle hides. */
	let moving = $state(false)
	/** The pointer using the tool. */
	let toolPointer = -1
	/** The pinch's start: the fingers' distance and the zoom then. */
	let pinch: { distance: number; zoom: number } | null = null

	/** A pointer event's position on the stage. */
	function local(e: { clientX: number; clientY: number }): [number, number] {
		const box = stage!.getBoundingClientRect()
		return [e.clientX - box.left, e.clientY - box.top]
	}

	/** The two pinching fingers' middle and distance. */
	function fingers() {
		const [a, b] = [...pointers.values()].filter((p) => p.type === 'touch')
		return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) }
	}

	/** Keeps the eraser's circle under the pointer: a mouse or pen hovering, or anything erasing. */
	function trackEraser(e: PointerEvent) {
		eraserAt = local(e)
	}

	function onPointerDown(e: PointerEvent) {
		trackEraser(e)
		if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return
		const role = e.button === 1 ? 'pan' : palm.down(e.pointerId, e.pointerType)
		if (role === 'ignore') return
		e.preventDefault()
		palette = false
		try {
			stage!.setPointerCapture(e.pointerId)
		} catch {
			// RECOVER: the pointer is already gone (or the event was made up by a script); nothing to capture,
			// and the gesture still runs on the stage's own events. Unguarded, a throw here left `pointers`
			// and `mode` unset for a press that had begun.
		}
		const [x, y] = local(e)
		pointers.set(e.pointerId, { x, y, type: e.pointerType })

		const touches = [...pointers.values()].filter((p) => p.type === 'touch').length
		if (e.pointerType === 'touch' && touches >= 2) {
			// A second finger: whatever the first began was the start of a pinch.
			session.cancelGesture()
			mode = 'pinch'
			pinch = { distance: fingers().distance, zoom: session.zoom }
			return
		}
		if (role === 'pan' || mode) {
			mode ??= 'pan'
			return
		}
		mode = 'tool'
		toolPointer = e.pointerId
		const [wx, wy] = session.toWorld(x, y)
		if (session.tool === 'pen') session.penDown(wx, wy, pressureOf(e), e.timeStamp)
		else if (session.tool === 'eraser') {
			session.eraseStart()
			session.eraseAt(wx, wy)
		} else session.lassoDown(wx, wy)
	}

	function onPointerMove(e: PointerEvent) {
		trackEraser(e)
		moving = mode === 'pan' || mode === 'pinch'
		const pointer = pointers.get(e.pointerId)
		if (!pointer) return
		const [x, y] = local(e)
		const dx = x - pointer.x
		const dy = y - pointer.y
		pointer.x = x
		pointer.y = y

		if (mode === 'pinch' && pinch) {
			const now = fingers()
			session.zoomAt((pinch.zoom * now.distance) / pinch.distance, now.x, now.y)
			// Both fingers moving together pan, half of each finger's move.
			if (e.pointerType === 'touch') session.panBy(dx / 2, dy / 2)
			return
		}
		if (mode === 'pan') {
			session.panBy(dx, dy)
			return
		}
		if (mode !== 'tool' || e.pointerId !== toolPointer) return
		// Every point the device saw, not just one per frame, so fast writing keeps its shape.
		const events = e.getCoalescedEvents?.() ?? []
		for (const ev of events.length ? events : [e]) {
			const [wx, wy] = session.toWorld(...local(ev))
			if (session.tool === 'pen') session.penMove(wx, wy, pressureOf(ev), ev.timeStamp)
			else if (session.tool === 'eraser') session.eraseAt(wx, wy)
			else session.lassoMove(wx, wy)
		}
	}

	function onPointerUp(e: PointerEvent, cancelled = false) {
		if (!pointers.has(e.pointerId)) return
		palm.up(e.pointerId)
		pointers.delete(e.pointerId)
		if (mode === 'tool' && e.pointerId === toolPointer) {
			toolPointer = -1
			if (cancelled) session.cancelGesture()
			else finishTool()
		}
		if (mode === 'pinch' && pointers.size < 2) pinch = null
		if (!pointers.size) mode = null
		moving = false
		// A finger lifted leaves nothing to hover: its circle goes with it.
		if (e.pointerType === 'touch') eraserAt = null
	}

	/** Ends the tool's gesture, telling when a day was too full to take it. */
	function finishTool() {
		let full: Day | null = null
		if (session.tool === 'pen') full = session.penUp()
		else if (session.tool === 'eraser') session.eraseEnd()
		else full = session.lassoUp()
		if (full) onFull(full)
	}

	/** Scrolling moves the view; with Ctrl (or a trackpad's pinch, which sends it) it zooms. */
	function onWheel(e: WheelEvent) {
		e.preventDefault()
		const [x, y] = local(e)
		if (e.ctrlKey || e.metaKey) session.zoomAt(session.zoom * Math.exp(-e.deltaY * 0.01), x, y)
		else session.panBy(-e.deltaX, -e.deltaY)
	}

	// (Added by hand: a listener given as an attribute could be passive, and couldn't stop the page zooming.)
	$effect(() => {
		const el = stage
		if (!el) return
		el.addEventListener('wheel', onWheel, { passive: false })
		return () => el.removeEventListener('wheel', onWheel)
	})

	async function save() {
		if (saving) return
		saving = true
		try {
			await onSave()
		} finally {
			saving = false
		}
	}

	const grid = $derived(session.grid)
	const selected = $derived(session.selection)
	const box = $derived(session.selectionBox)
</script>

<div class="oxi-ink-writer">
	<header class="oxi-ink-header">
		{#if !session.single}
			<button class="clickable-icon" aria-label="Back" onclick={onBack} {@attach icon('lucide-arrow-left')}></button>
		{/if}
		{#if onMonth}
			<button class="clickable-icon" aria-label="Previous month" onclick={() => onMonth(-1)} {@attach icon('lucide-chevron-left')}></button>
			<h2 class="oxi-ink-title">{title}</h2>
			<button class="clickable-icon" aria-label="Next month" onclick={() => onMonth(1)} {@attach icon('lucide-chevron-right')}></button>
		{:else}
			<h2 class="oxi-ink-title">{title}</h2>
		{/if}
		<button class="mod-cta oxi-ink-save" disabled={saving} onclick={save}>{saving ? 'Saving…' : 'Save'}</button>
		{#if session.single}
			<!-- A dialog closes with ×, as Obsidian's do (asking first when there's unsaved writing). -->
			<button class="clickable-icon" aria-label="Close" onclick={onBack} {@attach icon('lucide-x')}></button>
		{/if}
	</header>

	{#if !session.single}
		<div class="oxi-ink-weekdays" aria-hidden="true">
			{#each weekdays as day, i (i)}
				<span class:oxi-ink-sunday={i === 6}>{day}</span>
			{/each}
		</div>
	{/if}

	<div
		class="oxi-ink-stage"
		bind:this={stage}
		bind:clientWidth={stageWidth}
		bind:clientHeight={stageHeight}
		onpointerdown={onPointerDown}
		onpointermove={onPointerMove}
		onpointerleave={() => (eraserAt = null)}
		onpointerup={(e) => onPointerUp(e)}
		onpointercancel={(e) => onPointerUp(e, true)}
		oncontextmenu={(e) => e.preventDefault()}
		role="application"
		aria-label="Writing area"
	>
		{#if grid}
			<div class="oxi-ink-world" style:width="{grid.size.w}px" style:height="{grid.size.h}px" style:transform="translate({session.pan.x}px, {session.pan.y}px) scale({session.scale})">
				{#each grid.cells as cell (cell.date)}
					<div
						class="oxi-ink-day"
						class:oxi-ink-other={!cell.inMonth}
						class:oxi-ink-today={cell.date === today && !session.single}
						class:oxi-ink-single={!!session.single}
						style:left="{cell.x}px"
						style:top="{cell.y}px"
						style:width="{cell.w}px"
						style:height="{cell.h}px"
					>
						<!-- Writing on one day the cell is the whole screen: the day is named in the header instead. -->
						{#if !session.single}
							<span class="oxi-ink-number" class:oxi-ink-sunday={cell.col === 6}>{parts(cell.date).d}</span>
							{#each session.events.get(cell.date) ?? [] as event, i (i)}
								<span class="oxi-ink-event" style:--oxi-ink-event={event.color}>{event.title}</span>
							{/each}
						{/if}
					</div>
				{/each}
				<svg class="oxi-ink-strokes" width={grid.size.w} height={grid.size.h} viewBox="0 0 {grid.size.w} {grid.size.h}">
					{#each session.page as item (item.stroke)}
						<path
							d={session.pathOf(item.stroke)}
							transform="translate({item.stroke.x} {item.stroke.y})"
							fill={strokeCss(item.stroke.stroke)}
							opacity={item.stroke.opacity ?? 1}
							class:oxi-ink-picked={selected.has(item.stroke.id)}
						/>
					{/each}
					{#if session.live}
						<path d={session.livePath()} fill={strokeCss(session.color)} />
					{/if}
					{#if session.lasso?.kind === 'draw'}
						<polygon class="oxi-ink-lasso" points={session.lasso.points.map((p) => p.join(',')).join(' ')} stroke-width={1.5 / session.scale} />
					{/if}
					{#if box && selected.size}
						{@const pad = 4 / session.scale}
						<rect class="oxi-ink-selection" x={box.x - pad} y={box.y - pad} width={box.w + 2 * pad} height={box.h + 2 * pad} stroke-width={1.5 / session.scale} />
					{/if}
				</svg>
			</div>
		{/if}

		{#if session.single && !session.page.length && !session.live}
			<p class="oxi-ink-hint">Write anything here. It is fitted onto the date when you save.</p>
		{/if}

		{#if session.tool === 'eraser' && eraserAt && !moving}
			<!-- What the eraser takes: exactly the writing this circle touches. -->
			<div class="oxi-ink-eraser" style:left="{eraserAt[0]}px" style:top="{eraserAt[1]}px" style:--oxi-ink-eraser="{session.eraserRadius * 2}px" aria-hidden="true"></div>
		{/if}

		{#if zoomShown}
			<div class="oxi-ink-zoom">{Math.round(session.zoom * 100)}%</div>
		{/if}

		<div class="oxi-ink-toolbar" onpointerdown={(e) => e.stopPropagation()} role="toolbar" aria-label="Writing tools" tabindex="-1">
			{#if palette}
				<div class="oxi-ink-palette">
					{#each inkColors as color (color)}
						<button
							class="oxi-ink-swatch"
							class:is-active={session.color === color}
							aria-label="Colour: {color}"
							style:--oxi-ink-swatch={strokeCss(color)}
							onclick={() => {
								session.color = color
								palette = false
								if (session.tool !== 'pen') session.setTool('pen')
							}}
						></button>
					{/each}
				</div>
			{/if}
			{#each tools as t (t.tool)}
				<button class="clickable-icon" class:is-active={session.tool === t.tool} aria-label={t.label} aria-pressed={session.tool === t.tool} onclick={() => session.setTool(t.tool)} {@attach icon(t.icon)}></button>
			{/each}
			<button class="clickable-icon" aria-label="Undo" disabled={!session.canUndo} onclick={() => session.undo()} {@attach icon('lucide-undo-2')}></button>
			<button class="clickable-icon" aria-label="Redo" disabled={!session.canRedo} onclick={() => session.redo()} {@attach icon('lucide-redo-2')}></button>
			<button class="oxi-ink-colour" aria-label="Pen colour" aria-expanded={palette} style:--oxi-ink-swatch={strokeCss(session.color)} onclick={() => (palette = !palette)}></button>
			{#if selected.size}
				<button class="clickable-icon" aria-label="Delete the selected writing" onclick={() => session.deleteSelection()} {@attach icon('lucide-trash-2')}></button>
			{:else if session.single}
				<!-- One step, so Ctrl+Z brings it all back; Save then removes the day's writing. -->
				<button class="clickable-icon" aria-label="Delete all the writing on this day" disabled={!session.page.length} onclick={() => session.deleteAll()} {@attach icon('lucide-trash-2')}></button>
			{/if}
		</div>
	</div>
</div>

<style>
	/* The modal fills the screen, as Samsung's writing screen does. */
	:global(.modal.oxi-ink-modal) {
		width: 100vw;
		height: 100vh;
		max-width: 100vw;
		max-height: 100vh;
		padding: 0;
		border-radius: 0;
		border: none;
	}
	/* The writer has its own back arrow. Obsidian 1.15 renamed the × (`.modal-close-button` → `.modal-header-button`),
	   and the new one sat on top of Save; hide both names. */
	:global(.modal.oxi-ink-modal .modal-close-button),
	:global(.modal.oxi-ink-modal > .modal-header-button) {
		display: none;
	}
	:global(.modal.oxi-ink-modal .modal-content) {
		height: 100%;
		padding: 0;
	}
	/* One day: a large dialog over the calendar, roomy to write in, rather than the whole screen. */
	:global(.modal.oxi-ink-modal.oxi-ink-day-modal) {
		width: min(1100px, 92vw);
		height: min(760px, 86vh);
		border-radius: var(--modal-radius);
		border: var(--modal-border-width) solid var(--modal-border-color);
		overflow: hidden;
	}
	:global(.modal.oxi-ink-day-modal .oxi-ink-title) {
		text-align: left;
	}

	.oxi-ink-writer {
		display: flex;
		flex-direction: column;
		height: 100%;
		user-select: none;
		-webkit-user-select: none;
		padding-top: env(safe-area-inset-top);
		padding-bottom: env(safe-area-inset-bottom);
	}

	.oxi-ink-header {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
		padding: var(--size-4-2) var(--size-4-3);
	}
	.oxi-ink-title {
		margin: 0;
		font-size: var(--font-ui-larger);
		min-width: 9em;
		text-align: center;
	}
	.oxi-ink-save {
		margin-left: auto;
	}

	.oxi-ink-weekdays {
		display: grid;
		grid-template-columns: repeat(7, 1fr);
		text-align: center;
		font-size: var(--font-ui-small);
		color: var(--text-muted);
		padding-bottom: var(--size-4-1);
	}
	.oxi-ink-sunday {
		color: var(--color-red);
	}

	.oxi-ink-stage {
		position: relative;
		flex: 1;
		overflow: hidden;
		touch-action: none;
		cursor: crosshair;
		background: var(--background-primary);
	}

	/* With the eraser, the circle is the pointer. */
	.oxi-ink-stage:has(.oxi-ink-eraser) {
		cursor: none;
	}
	.oxi-ink-eraser {
		position: absolute;
		width: var(--oxi-ink-eraser);
		height: var(--oxi-ink-eraser);
		margin: calc(var(--oxi-ink-eraser) / -2) 0 0 calc(var(--oxi-ink-eraser) / -2);
		box-sizing: border-box;
		border-radius: 50%;
		border: 1.5px solid var(--text-muted);
		background: color-mix(in srgb, var(--background-modifier-hover) 60%, transparent);
		pointer-events: none;
	}

	.oxi-ink-world {
		position: absolute;
		left: 0;
		top: 0;
		transform-origin: 0 0;
	}

	.oxi-ink-day {
		position: absolute;
		box-sizing: border-box;
		overflow: hidden;
		border-radius: 6px;
		background: var(--background-secondary);
		padding: 2px 3px;
		display: flex;
		flex-direction: column;
		gap: 1px;
	}
	/* The one-day writer's page: the whole screen, without the month's rounded card. */
	.oxi-ink-single {
		border-radius: 0;
		background: transparent;
	}
	.oxi-ink-hint {
		position: absolute;
		inset: 40% 0 auto;
		margin: 0;
		text-align: center;
		color: var(--text-faint);
		pointer-events: none;
	}

	.oxi-ink-other {
		opacity: 0.45;
	}
	.oxi-ink-today {
		outline: 1px solid var(--interactive-accent);
	}
	.oxi-ink-number {
		align-self: center;
		font-size: 11px;
		font-weight: 600;
		line-height: 1.3;
	}
	.oxi-ink-event {
		font-size: 7px;
		line-height: 1.25;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		opacity: 0.55;
		border-left: 1.5px solid var(--oxi-ink-event);
		padding-left: 2px;
	}

	.oxi-ink-strokes {
		position: absolute;
		left: 0;
		top: 0;
		overflow: visible;
		pointer-events: none;
	}
	.oxi-ink-picked {
		filter: drop-shadow(0 0 1px var(--interactive-accent));
	}
	.oxi-ink-lasso,
	.oxi-ink-selection {
		fill: color-mix(in srgb, var(--interactive-accent) 8%, transparent);
		stroke: var(--interactive-accent);
		stroke-dasharray: 3 2;
	}

	.oxi-ink-zoom {
		position: absolute;
		top: var(--size-4-3);
		left: 50%;
		transform: translateX(-50%);
		padding: var(--size-4-1) var(--size-4-3);
		border-radius: var(--radius-l);
		background: var(--background-modifier-cover);
		color: var(--text-on-accent);
		font-size: var(--font-ui-medium);
		pointer-events: none;
	}

	.oxi-ink-toolbar {
		position: absolute;
		left: 50%;
		bottom: var(--size-4-4);
		transform: translateX(-50%);
		display: flex;
		align-items: center;
		gap: var(--size-4-1);
		padding: var(--size-4-1) var(--size-4-3);
		border-radius: 999px;
		background: var(--background-secondary-alt);
		box-shadow: var(--shadow-s);
		touch-action: manipulation;
	}
	.oxi-ink-toolbar .is-active {
		background: var(--background-modifier-active-hover);
		color: var(--interactive-accent);
	}
	.oxi-ink-colour,
	.oxi-ink-swatch {
		width: 22px;
		height: 22px;
		padding: 0;
		border-radius: 50%;
		border: 2px solid var(--background-modifier-border);
		background: var(--oxi-ink-swatch);
		box-shadow: none;
	}
	.oxi-ink-swatch.is-active {
		border-color: var(--interactive-accent);
	}
	.oxi-ink-palette {
		position: absolute;
		bottom: calc(100% + var(--size-4-2));
		left: 50%;
		transform: translateX(-50%);
		display: flex;
		gap: var(--size-4-2);
		padding: var(--size-4-2);
		border-radius: var(--radius-m);
		background: var(--background-secondary-alt);
		box-shadow: var(--shadow-s);
	}
</style>
