<!--
	@component
	A note's text, shown simply (`note/render.ts`): headings, lists, to-dos, quotes, code.
	Everything is rendered as text nodes; nothing from the note becomes markup.
	With `ontoggle`, to-dos are tickable.
-->
<script lang="ts">
	import { renderNote, type Block, type Run } from '../note/render'

	interface Props {
		text: string
		/** Called with a to-do's server index, its new state and its text; resolves false when refused. */
		ontoggle?: (task: { index: number; done: boolean; text: string }) => Promise<boolean>
	}

	let { text, ontoggle }: Props = $props()
	const blocks: Block[] = $derived(renderNote(text))
</script>

{#snippet runs(list: Run[])}
	{#each list as run, i (i)}<span class="run" class:bold={run.bold} class:italic={run.italic} class:code={run.code} class:strike={run.strike} class:mark={run.mark} class:link={run.link}>{run.text}</span>{/each}
{/snippet}

<div class="note">
	{#each blocks as block, i (i)}
		{#if block.kind === 'heading'}
			<p class="heading h{Math.min(block.level, 3)}" role="heading" aria-level={block.level + 1}>{@render runs(block.runs)}</p>
		{:else if block.kind === 'paragraph'}
			<p>{@render runs(block.runs)}</p>
		{:else if block.kind === 'item'}
			<div class="item" style:padding-left="{block.depth * 20}px">
				{#if block.task}
					{@const task = block.task}
					<label class="task" class:done={task.done}>
						<input type="checkbox" checked={task.done} disabled={!ontoggle} onchange={async (e) => {
								const box = e.currentTarget
								const done = box.checked
								// A refused tick puts the box back: the note didn't change.
								if (ontoggle && !(await ontoggle({ index: task.index, done, text: task.text }))) box.checked = !done
							}} />
						<span>{@render runs(block.runs)}</span>
					</label>
				{:else}
					<span class="marker" aria-hidden="true">{block.marker}</span>
					<span>{@render runs(block.runs)}</span>
				{/if}
			</div>
		{:else if block.kind === 'quote'}
			<blockquote>{@render runs(block.runs)}</blockquote>
		{:else if block.kind === 'code'}
			<pre>{block.text}</pre>
		{:else if block.kind === 'drawing'}
			<p class="drawing">Drawing (open the note in Obsidian to see it)</p>
		{:else}
			<hr />
		{/if}
	{/each}
</div>

<style>
	.note {
		display: flex;
		flex-direction: column;
		gap: 6px;
		overflow-wrap: anywhere;
	}
	p {
		margin: 0;
	}
	.heading {
		font-weight: 700;
		margin-top: 6px;
	}
	.h1 {
		font-size: 22px;
	}
	.h2 {
		font-size: 19px;
	}
	.h3 {
		font-size: 17px;
	}
	.item {
		display: flex;
		gap: 10px;
		align-items: flex-start;
	}
	.marker {
		min-width: 14px;
		color: var(--muted);
	}
	.task {
		display: flex;
		gap: 12px;
		align-items: flex-start;
		min-height: 36px;
		cursor: pointer;
	}
	.task input {
		width: 22px;
		height: 22px;
		margin: 0;
		flex: none;
		accent-color: var(--primary);
	}
	.task.done span {
		color: var(--muted);
		text-decoration: line-through;
	}
	blockquote {
		margin: 0;
		padding: 4px 12px;
		border-left: 3px solid var(--outline);
		color: var(--muted);
	}
	pre {
		margin: 0;
		padding: 10px 12px;
		border-radius: var(--radius-s);
		background: var(--surface-2);
		font-size: 13px;
		overflow-x: auto;
		white-space: pre-wrap;
	}
	.drawing {
		color: var(--muted);
		font-style: italic;
	}
	hr {
		width: 100%;
		border: none;
		border-top: 1px solid var(--outline);
	}
	.bold {
		font-weight: 700;
	}
	.italic {
		font-style: italic;
	}
	.code {
		font-family: ui-monospace, monospace;
		font-size: 0.92em;
		background: var(--surface-2);
		padding: 0 4px;
		border-radius: 4px;
	}
	.strike {
		text-decoration: line-through;
	}
	.mark {
		background: color-mix(in srgb, #ffd43b 45%, transparent);
	}
	.link {
		color: var(--primary);
	}
</style>
