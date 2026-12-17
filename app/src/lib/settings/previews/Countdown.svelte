<!--
	A deadline's countdown (`Countdown` in DeadlineKit.kt): bold, in its accent colour; an overdue one is the
	solid red pill with white "2d late", whatever the colour option.
-->
<script lang="ts">
	import type { ShownDeadline } from './sample.ts'

	/** The countdown's deadline. */
	interface Props {
		deadline: ShownDeadline
	}

	let { deadline }: Props = $props()
</script>

{#if deadline.overdue}
	<span class="pill">{deadline.countdown}</span>
{:else}
	<span class="countdown" style:color={deadline.accent}>{deadline.countdown}</span>
{/if}

<style>
	.countdown {
		flex: none;
		font-weight: 700;
	}

	/* `LATE_PILL` (#e5364b) in DeadlineLayout.kt; its white text needs no shadow. */
	.pill {
		flex: none;
		padding: 0 5px;
		border-radius: 7px;
		background: #e5364b;
		color: #ffffff;
		font-size: 0.85em;
		font-weight: 700;
		text-shadow: none;
	}
</style>
