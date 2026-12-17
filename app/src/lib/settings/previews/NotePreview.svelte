<!--
	The Note widget's body (NoteWidget.kt): the note's name as its header, then its to-dos; with no note
	picked, "Note" and the "Pick a note" button.
-->
<script lang="ts">
	import type { WidgetOptions } from '#lib/native/contract.ts'
	import { noteLook, SAMPLE_TODOS } from './sample.ts'

	/** What the Note preview follows. */
	interface Props {
		/** The widget's note: picked, today's daily note, or none. */
		note: WidgetOptions['note']
		/** The preview's today: a daily note's title while its path is unknown. */
		today: Date
	}

	let { note, today }: Props = $props()

	const look = $derived(noteLook(note, today))
</script>

<div class="header">{look.title}</div>

{#if look.pick}
	<div class="pick"><span>Pick a note</span></div>
{:else}
	{#each SAMPLE_TODOS as todo (todo.text)}
		<div class="todo" class:done={todo.done}>
			<span class="box"></span>
			<span>{todo.text}</span>
		</div>
	{/each}
{/if}

<style>
	.header {
		padding-bottom: 6px;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		font-size: 14px;
		font-weight: 700;
	}

	.todo {
		display: flex;
		align-items: center;
		gap: 7px;
		padding: 3px 0;
	}

	/* Unticked boxes in the muted colour, a ticked one filled in the text colour (`CheckboxDefaults.colors`). */
	.box {
		flex: none;
		box-sizing: border-box;
		width: 11px;
		height: 11px;
		border: 1.5px solid #a4a4a8;
		border-radius: 2px;
	}

	.done {
		color: #a4a4a8;
		text-decoration: line-through;
	}

	.done .box {
		border-color: #f2f2f2;
		background: #f2f2f2;
	}

	.pick {
		display: grid;
		place-items: center;
		height: 80px;
	}

	/* `PickButton` in NoteWidget.kt: #4F6BED, fully rounded. */
	.pick span {
		padding: 7px 16px;
		border-radius: 20px;
		background: #4f6bed;
		font-size: 13px;
		font-weight: 700;
		text-shadow: none;
	}
</style>
