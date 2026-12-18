<!--
	@component
	Shows the current notice (`notices.svelte.ts`) above the bottom edge, with its action.
-->
<script lang="ts">
	import { notices } from '../notices.svelte'
	import IconButton from './IconButton.svelte'
</script>

{#if notices.current}
	{@const notice = notices.current}
	<div class="notice {notice.tone}" role={notice.tone === 'error' ? 'alert' : 'status'}>
		<p>{notice.text}</p>
		{#if notice.action}
			{@const action = notice.action}
			<button
				type="button"
				class="action"
				onclick={() => {
					// → GOTCHA: `notice` and `action` are `{@const}`s, read again from `notices.current` on every use;
					//   after `dismiss` that's null, so `action.run` threw and Undo never ran. Take both first.
					const { id } = notice
					const { run } = action
					notices.dismiss(id)
					run()
				}}>{action.label}</button
			>
		{/if}
		{#if notice.tone === 'error'}<IconButton icon="close" label="Dismiss" onclick={() => notices.dismiss(notice.id)} />{/if}
	</div>
{/if}

<style>
	.notice {
		position: fixed;
		left: 12px;
		right: 12px;
		bottom: calc(96px + var(--safe-bottom));
		z-index: 60;
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 48px;
		padding: 4px 4px 4px 16px;
		border-radius: var(--radius-s);
		background: var(--on-bg);
		color: var(--bg);
		box-shadow: var(--shadow);
		animation: in 160ms ease-out;
	}
	.error {
		background: var(--danger-container);
		color: var(--danger);
	}
	p {
		flex: 1;
		margin: 6px 0;
		font-size: 14px;
	}
	.action {
		border: none;
		background: transparent;
		color: var(--primary-container);
		font-weight: 700;
		padding: 0 12px;
		min-height: 40px;
		cursor: pointer;
	}
	@keyframes in {
		from {
			transform: translateY(12px);
			opacity: 0;
		}
	}
</style>
