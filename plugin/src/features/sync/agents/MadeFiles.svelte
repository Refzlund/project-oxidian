<!--
	Files made or changed with an access, a row each: what happened to it, where it is, when, and who it was as far as that
	is known. Opened by its name, and its earlier versions by the clock.
-->
<script lang="ts">
	import { setIcon } from 'obsidian'
	import type { AgentChange } from '@oxidian/protocol'
	import type { AgentPorts } from './ports'
	import { actionWord, changeLine, cut } from './wording'

	interface Props {
		files: readonly AgentChange[]
		/** Who changed a file, and what they did to it and when, where that isn't the file's own latest. */
		part: (change: AgentChange) => { action?: AgentChange['action']; last?: number; who: string | null }
		ports: Pick<AgentPorts, 'open' | 'history'>
		now: number
	}
	let { files, part, ports, now }: Props = $props()

	function icon(el: HTMLElement, name: string) {
		setIcon(el, name)
	}
	const nameOf = (path: string) => cut(path.slice(path.lastIndexOf('/') + 1), 120)
</script>

<ul class="oxidian-agent-files">
	{#each files as change (change.fileId)}
		{@const { who, action = change.action, last = change.last } = part(change)}
		<li>
			<span class={['oxidian-agent-action', `is-${action}`]}>{actionWord({ action })}</span>
			<span class="oxidian-agent-file">
				{#if change.action === 'deleted'}
					<span class="oxidian-agent-gone">{nameOf(change.path)}</span>
				{:else}
					<button class="oxidian-agent-open" onclick={() => ports.open(change.path)}>{nameOf(change.path)}</button>
				{/if}
				<span class="oxidian-agent-where">{changeLine({ ...change, action, last }, now, who)}</span>
			</span>
			{#if change.action !== 'deleted'}
				<button class="clickable-icon" aria-label="Its earlier versions" onclick={() => ports.history(change.path)} use:icon={'history'}></button>
			{/if}
		</li>
	{/each}
</ul>

<style>
	.oxidian-agent-files {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.oxidian-agent-files li {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
		padding: var(--size-4-1) 0;
	}
	.oxidian-agent-file {
		display: flex;
		flex: 1;
		flex-direction: column;
		align-items: flex-start;
		min-width: 0;
	}
	.oxidian-agent-open {
		height: auto;
		padding: 0;
		color: var(--link-color);
		text-align: start;
		white-space: normal;
		overflow-wrap: anywhere;
		background: none;
		box-shadow: none;
		cursor: pointer;
	}
	.oxidian-agent-open:hover {
		text-decoration: underline;
	}
	.oxidian-agent-gone {
		text-decoration: line-through;
		overflow-wrap: anywhere;
	}
	.oxidian-agent-where {
		color: var(--text-muted);
		font-size: var(--font-ui-smaller);
		overflow-wrap: anywhere;
	}
	.oxidian-agent-action {
		flex: none;
		width: 5.5em;
		padding: 0 var(--size-4-2);
		color: var(--text-muted);
		font-size: var(--font-ui-smaller);
		text-align: center;
		background: var(--background-modifier-hover);
		border-radius: var(--radius-l);
	}
	.oxidian-agent-action.is-new {
		color: var(--color-green);
		background: rgba(var(--color-green-rgb), 0.15);
	}
	.oxidian-agent-action.is-deleted {
		color: var(--color-red);
		background: rgba(var(--color-red-rgb), 0.15);
	}
</style>
