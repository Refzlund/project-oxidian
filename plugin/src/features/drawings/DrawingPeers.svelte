<!--
	The others in the drawing (`presence.ts`): each person's pointer as an arrow in their colour with their name
	beside it, and an outline in their colour round what they have selected, drawn through this person's camera.
	Over the canvas, taking no presses and hidden from screen readers, which get "Basia is here" instead.
-->
<script lang="ts">
	import type { Peer } from '../../shared/live-view'
	import type { DrawingElement } from './model'
	import { hereText, peerMarks } from './presence'
	import type { DrawingCamera } from './session.svelte'

	interface Props {
		/** Everyone else in the note (`peersOf`). */
		peers: readonly Peer[]
		camera: DrawingCamera
		/** The elements as shown, by id: what a selection outlines. */
		elements: ReadonlyMap<string, DrawingElement>
	}

	let { peers, camera, elements }: Props = $props()

	const marks = $derived(peerMarks(peers, camera, elements))
	const here = $derived(hereText(marks))
</script>

{#if marks.length}
	<div class="oxidian-drawing-peers" aria-hidden="true">
		<svg class="oxidian-drawing-peers-outlines">
			{#each marks as mark (mark.id)}
				{#each mark.outlines as box (box.id)}
					<rect
						x={box.x}
						y={box.y}
						width={box.w}
						height={box.h}
						rx="3"
						stroke={mark.color}
						transform={box.angle ? `rotate(${box.angle} ${box.x + box.w / 2} ${box.y + box.h / 2})` : undefined}
					/>
				{/each}
			{/each}
		</svg>
		{#each marks as mark (mark.id)}
			{#if mark.cursor}
				<div class="oxidian-drawing-peer" style:transform={`translate(${mark.cursor.x}px, ${mark.cursor.y}px)`}>
					<svg class="oxidian-drawing-peer-arrow" width="16" height="20" viewBox="0 0 16 20">
						<path d="M1,1 L1,16 L5,12.5 L7.8,18.6 L10.4,17.4 L7.7,11.4 L13,11.4 Z" fill={mark.color} />
					</svg>
					<span class="oxidian-drawing-peer-name" style:background-color={mark.color} style:color={mark.ink}>{mark.name}</span>
				</div>
			{/if}
		{/each}
	</div>
{/if}
<span class="oxidian-drawing-sr-only" aria-live="polite">{here}</span>

<style>
	.oxidian-drawing-peers {
		position: absolute;
		inset: 0;
		overflow: hidden;
		pointer-events: none;
	}

	.oxidian-drawing-peers-outlines {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		overflow: visible;
	}

	.oxidian-drawing-peers-outlines rect {
		fill: none;
		stroke-width: 2;
	}

	/* Its top-left is the pointer's tip; the arrow's tip is at (1, 1) of its box. */
	.oxidian-drawing-peer {
		position: absolute;
		left: -1px;
		top: -1px;
		display: flex;
		align-items: flex-start;
		/* (No transition: the pointer is already played back smoothly, every frame, in drawing coordinates (`shared/live-presence.ts`), and a transition would trail behind the canvas while this person pans.) */
		will-change: transform;
	}

	/* (A white edge, so the arrow shows on any paper and over shapes of its own colour.) */
	.oxidian-drawing-peer-arrow path {
		stroke: white;
		stroke-width: 1.2;
		stroke-linejoin: round;
	}

	.oxidian-drawing-peer-name {
		margin: 14px 0 0 -2px;
		padding: 1px 6px;
		border-radius: 4px;
		font-size: var(--font-ui-smaller);
		line-height: 1.5;
		white-space: nowrap;
		max-width: 160px;
		overflow: hidden;
		text-overflow: ellipsis;
	}
</style>
