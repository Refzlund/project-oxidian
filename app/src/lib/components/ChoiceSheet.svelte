<!--
	@component
	A sheet that asks one question with a few answers, such as the repeating-event question
	"Only this one / This and the following / All of them". Picking an answer closes it.
-->
<script lang="ts" generics="T">
	import Sheet from './Sheet.svelte'
	import Row from './Row.svelte'
	import type { IconName } from './icons'

	interface Props {
		open: boolean
		title: string
		/** A sentence under the title explaining the choice. */
		message?: string
		choices: readonly { value: T; label: string; detail?: string; icon?: IconName; selected?: boolean }[]
		onpick: (value: T) => void
		onclose: () => void
	}

	let { open, title, message, choices, onpick, onclose }: Props = $props()
</script>

<Sheet {open} {title} {onclose}>
	{#if message}<p class="message">{message}</p>{/if}
	<div role="list">
		{#each choices as choice, i (i)}
			<div role="listitem">
				<Row icon={choice.icon ?? (choice.selected ? 'check' : undefined)} label={choice.label} detail={choice.detail} onclick={() => onpick(choice.value)} />
			</div>
		{/each}
	</div>
</Sheet>

<style>
	.message {
		margin: 0 16px 8px;
		color: var(--muted);
	}
</style>
