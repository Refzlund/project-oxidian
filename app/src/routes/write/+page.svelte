<!--
	Write on calendar (Samsung's pictures): the month, with a pen in colours, an eraser, undo,
	redo and a lasso to move writing; pinch to zoom (the "329 %" pill) and pan. Save sends one
	`ink` command per day touched. Leaving with unsaved writing asks first.
	The logic is in `#lib/ink/write-session.svelte.ts`; this is markup and wiring.
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import { page } from '$app/state'
	import { addDays, parseWhen, parts, weekday } from '@oxidian/calendar'
	import { byDay, occurrencesIn } from '#lib/calendar/entries.ts'
	import { MONTH_LONG, MONTH_SHORT, WEEKDAY_LETTER } from '#lib/calendar/format.ts'
	import ChoiceSheet from '#lib/components/ChoiceSheet.svelte'
	import IconButton from '#lib/components/IconButton.svelte'
	import TopBar from '#lib/components/TopBar.svelte'
	import { PEN_COLORS, PEN_SIZES, strokeCss, strokeOutline } from '#lib/ink/stroke.ts'
	import { WriteSession, type PenSize } from '#lib/ink/write-session.svelte.ts'
	import { call } from '#lib/native/index.ts'
	import { commandErrorText, notices } from '#lib/notices.svelte.ts'
	import { app } from '#lib/state.svelte.ts'

	const start = parseWhen(page.url.searchParams.get('day'))?.day ?? app.today
	const session = new WriteSession(start, (day) => notices.show(`The writing already on ${dayName(day)} isn’t on this phone yet, so nothing can be written there now.`, { tone: 'error' }))

	// The writing on days whose Ink note came without its text (the vault on this phone is behind the server): asked
	// for at once, and those days stay locked until it comes (write-session.svelte.ts).
	for (const { fileId } of session.waiting) {
		call('noteText', { fileId }).then(
			(answer) => (answer.text === null ? session.unavailable(fileId) : session.loadDay(fileId, answer.text)),
			(error) => {
				// REPORT: that day stays locked, and the page says so; the cause goes to the log.
				console.error('[oxidian-companion] reading an Ink note’s text failed', error)
				session.unavailable(fileId)
			}
		)
	}

	/** A day as the notices name it: `18 December`. */
	const dayName = (day: string) => `${parts(day).d} ${MONTH_LONG[parts(day).m - 1]}`
	const unavailableText = $derived([...session.unavailableDays].sort().map(dayName).join(', '))

	let viewport = $state<HTMLDivElement>()
	let width = $state(0)
	let height = $state(0)
	let leaving = $state(false)
	let pillVisible = $state(false)

	$effect(() => {
		if (width && height) session.resize(width, height)
	})

	// The zoom pill shows while zooming, then fades.
	$effect(() => {
		if (!session.zoomShown) return
		pillVisible = true
		const timer = setTimeout(() => (pillVisible = false), 1200)
		return () => clearTimeout(timer)
	})

	const month = $derived(parts(session.monthStart))
	const title = $derived(month.y === parts(app.today).y ? MONTH_LONG[month.m - 1] : `${MONTH_SHORT[month.m - 1]} ${month.y}`)
	const firstCell = $derived(session.cells[0]?.day)
	const lastCell = $derived(session.cells[session.cells.length - 1]?.day)
	const events = $derived(firstCell && lastCell ? byDay(occurrencesIn(app.entries, firstCell, lastCell, app.zone), firstCell, lastCell) : new Map())
	const headerDays = $derived(session.cells.slice(0, 7).map((c) => c.day))

	const rect = () => viewport!.getBoundingClientRect()

	function back() {
		if (session.dirty) leaving = true
		else leave()
	}

	function leave() {
		if (history.length > 1) history.back()
		else void goto('/', { replace: true })
	}

	async function save() {
		const commands = session.commands()
		if (!commands.length) return leave()
		session.saving = true
		try {
			const refused = await app.sendAll(commands)
			if (refused) {
				notices.show(refused.result.error === 'too-large' ? `${commands[refused.index].t === 'ink' ? (commands[refused.index] as { day: string }).day : 'That day'} is full: its handwriting is over 256 KB. Erase some first.` : commandErrorText(refused.result.error), { tone: 'error' })
				return
			}
			notices.show(app.status?.queued ? 'Writing saved on this phone. It’s sent when you’re back online.' : 'Writing saved')
			leave()
		} catch (error) {
			// REPORT: the writing stays on screen, so nothing is lost; the cause goes to the log.
			console.error('[oxidian-companion] saving the writing failed', error)
			notices.show(`The writing couldn’t be saved: ${error instanceof Error ? error.message : String(error)}`, { tone: 'error' })
		} finally {
			session.saving = false
		}
	}

	const SIZES: { value: PenSize; label: string }[] = [
		{ value: 'thin', label: 'Thin pen' },
		{ value: 'medium', label: 'Medium pen' },
		{ value: 'thick', label: 'Thick pen' }
	]
</script>

<div class="write">
	<TopBar onback={back}>
		{#snippet center()}
			<div class="month-nav">
				<IconButton icon="back" label="Previous month" onclick={() => session.showMonth(addDays(session.monthStart, -1))} />
				<h1>{title}</h1>
				<IconButton icon="forward" label="Next month" onclick={() => session.showMonth(addDays(session.monthStart, 32))} />
			</div>
		{/snippet}
		{#snippet actions()}
			<button type="button" class="save" disabled={session.saving} onclick={() => void save()}>{session.saving ? 'Saving…' : 'Save'}</button>
		{/snippet}
	</TopBar>

	{#if unavailableText}
		<p class="waiting" role="status">The writing on {unavailableText} isn’t on this phone yet, so those days can’t be written on now.</p>
	{:else if session.locked.size}
		<p class="waiting" role="status">Loading the writing already on the calendar…</p>
	{/if}

	<div class="weekdays" aria-hidden="true">
		{#each headerDays as day (day)}<span class:sunday={weekday(day) === 7}>{WEEKDAY_LETTER[weekday(day) - 1]}</span>{/each}
	</div>

	<div
		class="viewport"
		bind:this={viewport}
		bind:clientWidth={width}
		bind:clientHeight={height}
		role="application"
		aria-label="Write on the calendar. Draw with a pen or a finger; pinch to zoom."
		onpointerdown={(e) => {
			viewport?.setPointerCapture(e.pointerId)
			session.down(e, rect())
		}}
		onpointermove={(e) => session.move(e, rect())}
		onpointerup={(e) => session.up(e)}
		onpointercancel={(e) => session.cancel(e)}
	>
		<div class="stage" style:width="{session.boardWidth}px" style:height="{session.boardHeight}px" style:transform="translate({session.panX}px, {session.panY}px) scale({session.zoom})">
			{#each session.cells as cell (cell.day)}
				{@const p = parts(cell.day)}
				{@const dayEvents = events.get(cell.day) ?? []}
				<div class="cell" class:other={p.m !== month.m} class:today={cell.day === app.today} style:left="{cell.x}px" style:top="{cell.y}px" style:width="{cell.w}px" style:height="{cell.h}px">
					<span class="number" class:sunday={weekday(cell.day) === 7}>{p.d}</span>
					{#each dayEvents.slice(0, 3) as item (item.entry.item.fileId + item.occ.original)}
						<span class="event" style:--color={item.entry.color}>{item.entry.label}</span>
					{/each}
					<!-- Say that more exist, as the month view does: a fourth event was dropped silently. -->
					{#if dayEvents.length > 3}<span class="more">+{dayEvents.length - 3}</span>{/if}
				</div>
			{/each}

			<svg class="ink" width={session.boardWidth} height={session.boardHeight} aria-hidden="true">
				<defs>
					{#each session.cells as cell (cell.day)}
						<clipPath id="day-{cell.day}"><rect x={cell.x} y={cell.y} width={cell.w} height={cell.h} rx="10" /></clipPath>
					{/each}
				</defs>
				{#each [...session.visible.values()] as slot (slot.cell.day)}
					<g clip-path="url(#day-{slot.cell.day})">
						{#each slot.strokes as el (el.id)}
							{@const selected = session.selection.has(el.id)}
							<path d={strokeOutline(el)} transform="translate({el.x + (selected ? session.drag.dx : 0)} {el.y + (selected ? session.drag.dy : 0)})" fill={strokeCss(el.stroke)} opacity={el.opacity ?? (el.highlighter ? 0.35 : 1)} class:selected />
						{/each}
					</g>
				{/each}
				{#if session.live}<path d={session.live.d} fill={strokeCss(session.live.color)} />{/if}
				{#if session.lasso}<polyline points={session.lasso.map((p) => p.join(',')).join(' ')} class="lasso" />{/if}
				{#if session.selectionBox}
					{@const box = session.selectionBox}
					<rect x={box.x + session.drag.dx} y={box.y + session.drag.dy} width={box.w} height={box.h} class="selection" rx="6" />
				{/if}
			</svg>
		</div>

		{#if pillVisible || session.zoom > 1}
			<button type="button" class="pill" class:faded={!pillVisible} onpointerdown={(e) => e.stopPropagation()} onclick={() => session.resetZoom()} aria-label="Zoom {Math.round(session.zoom * 100)} percent. Tap for 100 percent.">{Math.round(session.zoom * 100)}%</button>
		{/if}
	</div>

	<div class="tools">
		{#if session.tool === 'pen'}
			<div class="options" role="group" aria-label="Pen colour and size">
				{#each PEN_COLORS as color (color)}
					<button type="button" class="color" style:background={strokeCss(color)} aria-label="Colour {color}" aria-pressed={session.color === color} onclick={() => (session.color = color)}></button>
				{/each}
				<span class="sep"></span>
				{#each SIZES as size (size.value)}
					<button type="button" class="size" aria-label={size.label} aria-pressed={session.size === size.value} onclick={() => (session.size = size.value)}>
						<span style:width="{PEN_SIZES[size.value] * 3}px" style:height="{PEN_SIZES[size.value] * 3}px"></span>
					</button>
				{/each}
			</div>
		{/if}
		<div class="bar" role="toolbar" aria-label="Writing tools">
			<IconButton icon="pen" label="Pen" active={session.tool === 'pen'} onclick={() => session.setTool('pen')} />
			<IconButton icon="eraser" label="Eraser" active={session.tool === 'eraser'} onclick={() => session.setTool('eraser')} />
			<IconButton icon="undo" label="Undo" disabled={!session.canUndo} onclick={() => session.undo()} />
			<IconButton icon="redo" label="Redo" disabled={!session.canRedo} onclick={() => session.redo()} />
			<IconButton icon="lasso" label="Lasso: select writing to move it" active={session.tool === 'lasso'} onclick={() => session.setTool('lasso')} />
			{#if session.selection.size}<IconButton icon="trash" label="Delete the selected writing" onclick={() => session.deleteSelection()} />{/if}
		</div>
	</div>
</div>

<ChoiceSheet
	open={leaving}
	title="Leave without saving?"
	message="Your writing on the calendar hasn’t been saved."
	choices={[
		{ value: 'save', label: 'Save', icon: 'check' },
		{ value: 'discard', label: 'Discard', icon: 'trash' },
		{ value: 'stay', label: 'Keep writing', icon: 'pen' }
	]}
	onpick={(choice) => {
		leaving = false
		if (choice === 'save') void save()
		else if (choice === 'discard') leave()
	}}
	onclose={() => (leaving = false)}
/>

<style>
	.write {
		height: 100dvh;
		display: flex;
		flex-direction: column;
		background: var(--bg);
	}
	.month-nav {
		display: flex;
		align-items: center;
		gap: 2px;
	}
	h1 {
		margin: 0;
		font-size: 22px;
		font-weight: 700;
		min-width: 0;
		text-align: center;
		flex: 1;
	}
	.save {
		min-height: 44px;
		padding: 0 16px;
		border: none;
		background: transparent;
		color: var(--primary);
		font-size: 17px;
		font-weight: 700;
		cursor: pointer;
	}
	.waiting {
		margin: 0;
		padding: 0 12px 6px;
		font-size: 13px;
		color: var(--muted);
	}
	.weekdays {
		display: grid;
		grid-template-columns: repeat(7, 1fr);
		padding: 0 6px 4px;
		text-align: center;
		font-size: 13px;
		font-weight: 700;
		color: var(--muted);
	}
	.sunday {
		color: var(--sunday);
	}
	.viewport {
		position: relative;
		flex: 1;
		min-height: 0;
		margin: 0 6px;
		overflow: hidden;
		touch-action: none;
		user-select: none;
		-webkit-user-select: none;
	}
	.stage {
		position: absolute;
		left: 0;
		top: 0;
		transform-origin: 0 0;
	}
	.cell {
		position: absolute;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 2px;
		padding: 4px 3px;
		border-radius: 10px;
		background: var(--surface);
		overflow: hidden;
		pointer-events: none;
	}
	.cell.other {
		opacity: 0.5;
	}
	.number {
		font-weight: 700;
		font-size: 15px;
		padding: 0 5px;
		border-radius: 7px;
	}
	.today .number {
		background: var(--on-bg);
		color: var(--bg);
	}
	.more {
		font-size: 10px;
		line-height: 1.2;
		color: var(--muted);
	}
	.event {
		align-self: stretch;
		padding-left: 4px;
		border-left: 3px solid var(--color);
		font-size: 10px;
		line-height: 1.2;
		color: var(--muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.ink {
		position: absolute;
		left: 0;
		top: 0;
		overflow: visible;
		pointer-events: none;
	}
	.selected {
		filter: drop-shadow(0 0 2px var(--primary));
	}
	.lasso {
		fill: color-mix(in srgb, var(--primary) 10%, transparent);
		stroke: var(--primary);
		stroke-width: 1.5;
		stroke-dasharray: 4 3;
		vector-effect: non-scaling-stroke;
	}
	.selection {
		fill: none;
		stroke: var(--primary);
		stroke-width: 1.5;
		stroke-dasharray: 5 4;
		vector-effect: non-scaling-stroke;
	}
	.pill {
		position: absolute;
		left: 50%;
		top: 45%;
		transform: translate(-50%, -50%);
		min-width: 120px;
		min-height: 56px;
		padding: 0 24px;
		border: none;
		border-radius: 20px;
		background: rgb(220 220 220 / 0.92);
		color: #111;
		font-size: 28px;
		font-weight: 700;
		transition: opacity 300ms;
	}
	.pill.faded {
		top: auto;
		bottom: 12px;
		left: auto;
		right: 12px;
		transform: none;
		min-width: 0;
		min-height: 36px;
		padding: 0 12px;
		font-size: 14px;
		border-radius: 999px;
		opacity: 0.85;
	}
	.tools {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 8px;
		padding: 8px 12px calc(12px + var(--safe-bottom));
	}
	.bar,
	.options {
		display: flex;
		align-items: center;
		gap: 4px;
		padding: 4px 8px;
		border-radius: 999px;
		background: var(--surface-3);
	}
	.color {
		width: 30px;
		height: 30px;
		border-radius: 50%;
		border: 3px solid var(--surface-3);
		outline: 1px solid var(--outline);
		cursor: pointer;
	}
	.color[aria-pressed='true'] {
		outline: 2px solid var(--on-bg);
	}
	.sep {
		width: 1px;
		height: 22px;
		margin: 0 4px;
		background: var(--outline);
	}
	.size {
		width: 36px;
		height: 36px;
		display: grid;
		place-items: center;
		border: none;
		border-radius: 50%;
		background: transparent;
		cursor: pointer;
	}
	.size span {
		display: block;
		border-radius: 50%;
		background: var(--on-bg);
	}
	.size[aria-pressed='true'] {
		background: var(--primary-container);
	}
</style>
