<!--
	@component
	Something Android allows or refuses: a green or orange dot, the permission's name, one line on what it
	means, and a button to fix it only while it's refused.
-->
<script lang="ts">
	import Button from '#lib/components/Button.svelte'

	interface Props {
		label: string
		detail: string
		/** Allowed. */
		ok: boolean
		/** The fixing button's label ("Allow", "Fix"), shown while refused. */
		action?: string
		onaction?: () => void
	}

	let { label, detail, ok, action, onaction }: Props = $props()
</script>

<div class="status">
	<span class="dot" class:ok aria-hidden="true"></span>
	<span class="text">
		<span class="label">{label}</span>
		<span class="detail" class:ok>{detail}</span>
	</span>
	{#if !ok && action && onaction}<Button onclick={onaction}>{action}</Button>{/if}
</div>

<style>
	.status {
		display: flex;
		align-items: center;
		gap: 12px;
		min-height: 64px;
		padding: 14px 22px;
	}
	.dot {
		align-self: flex-start;
		flex: none;
		width: 10px;
		height: 10px;
		margin-top: 8px;
		border-radius: 50%;
		background: var(--warning);
	}
	.dot.ok {
		background: #4cc38a;
	}
	.text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
	}
	.label {
		font-size: 17px;
	}
	.detail {
		font-size: 14px;
		color: var(--warning);
	}
	.detail.ok {
		color: var(--muted);
	}
</style>
