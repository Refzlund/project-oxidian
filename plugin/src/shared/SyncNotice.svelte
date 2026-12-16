<!--
	Sync's notice at the top middle of a view that hides the status bar (drawings, spreadsheets): a quiet
	pill while sync is offline, paused, left files out or runs a big download (see `sync-notice.ts`),
	nothing otherwise. The details show on hover (the aria-label); screen readers hear them from the live
	region, which is always there so a change is announced. Where it sits is the view's business: it
	passes a `class` and places it in its own CSS (`.oxidian-sheet-sync-notice` in spreadsheets).
-->
<script lang="ts">
	import { setIcon } from 'obsidian'
	import type { SyncNotice } from './sync-notice'

	let { notice, class: place = '' }: { notice: SyncNotice | null; class?: string } = $props()
</script>

{#if notice}
	<div class={['oxidian-sync-notice', place]} aria-label={notice.detail} data-tooltip-position="bottom">
		{#key notice.icon}
			<span class="oxidian-sync-notice-icon" aria-hidden="true" {@attach (el) => setIcon(el, notice.icon)}></span>
		{/key}
		<span aria-hidden="true">{notice.label}</span>
	</div>
{/if}
<div class="oxidian-sync-notice-live" role="status">{notice?.detail ?? ''}</div>
