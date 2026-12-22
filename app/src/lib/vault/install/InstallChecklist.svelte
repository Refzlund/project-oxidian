<!--
	@component
	The install's checklist, ticking off live: Obsidian, the folder, the files (with their count), the link. Obsidian's
	line carries "Get Obsidian" while it isn't installed; the download goes on meanwhile.
-->
<script lang="ts">
	import Button from '../../components/Button.svelte'
	import Icon from '../../components/Icon.svelte'
	import type { InstallState } from '../../native/contract'
	import { STEP_LABELS, STEP_ORDER } from './install-text'

	interface Props {
		state: InstallState
		/** Opens Obsidian on Google Play. */
		ongetobsidian: () => void
		/** A button waits for an action. */
		busy?: boolean
	}

	let { state, ongetobsidian, busy = false }: Props = $props()
</script>

<ol class="checklist">
	{#each STEP_ORDER as key (key)}
		{@const step = state.steps[key]}
		<li class={step}>
			<span class="mark" aria-hidden="true">
				{#if step === 'done'}<Icon name="check" size={18} />{:else if step === 'active'}<span class="spinner"></span>{/if}
			</span>
			<span class="text">
				<span class="label">{STEP_LABELS[key]}</span>
				{#if key === 'files' && state.progress && step !== 'todo'}<span class="detail">{state.progress.text}</span>{/if}
				{#if key === 'obsidian' && step !== 'done'}
					<Button variant="tonal" icon="open" onclick={ongetobsidian} disabled={busy}>Get Obsidian</Button>
				{/if}
			</span>
			<span class="sr-only">{step === 'done' ? 'done' : step === 'active' ? 'in progress' : 'to do'}</span>
		</li>
	{/each}
</ol>

<style>
	.checklist {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 14px;
	}
	li {
		display: flex;
		align-items: flex-start;
		gap: 12px;
	}
	li.todo .label {
		color: var(--muted);
	}
	.mark {
		flex: none;
		width: 26px;
		height: 26px;
		border-radius: 50%;
		border: 2px solid var(--outline, var(--muted));
		display: grid;
		place-items: center;
	}
	li.done .mark {
		background: var(--primary);
		border-color: var(--primary);
		color: var(--on-primary);
	}
	.spinner {
		width: 14px;
		height: 14px;
		border-radius: 50%;
		border: 2px solid var(--primary);
		border-right-color: transparent;
		animation: spin 0.9s linear infinite;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
	.text {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 6px;
		padding-top: 2px;
	}
	.label {
		font-weight: 600;
	}
	.detail {
		font-size: 14px;
		color: var(--muted);
		font-variant-numeric: tabular-nums;
	}
	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip: rect(0 0 0 0);
	}
</style>
