<!--
	Settings · Search: finds a setting by its name or an everyday word for it, and opens its page at its group
	(search.ts). The query lives in the address (`?q=`), so coming Back from a result shows the same results.
-->
<script lang="ts">
	import { goto, replaceState } from '$app/navigation'
	import { page } from '$app/state'
	import IconButton from '#lib/components/IconButton.svelte'
	import { call } from '#lib/native/index.ts'
	import { searchSettings } from '#lib/settings/search.ts'
	import SettingRow from '#lib/settings/ui/SettingRow.svelte'
	import SettingsGroup from '#lib/settings/ui/SettingsGroup.svelte'
	import { app } from '#lib/state.svelte.ts'

	// → GOTCHA: from the address bar, not `page.url`: coming Back to an entry `replaceState` wrote, SvelteKit's
	//   `page.url` didn't carry its `?q=` yet (measured in the mock), and the field came back empty.
	let query = $state(new URLSearchParams(location.search).get('q') ?? '')
	let input = $state<HTMLInputElement>()
	$effect(() => input?.focus())

	// Until the phone answers, as if a widget is placed: only with none do the widgets' results open elsewhere.
	let widgetsPlaced = $state(true)
	call('placedWidgets', {}).then(
		({ widgets }) => (widgetsPlaced = widgets.length > 0),
		(error) => console.error('[oxidian-companion] placedWidgets failed', error)
	)

	const results = $derived(searchSettings(query, { flavor: app.status?.flavor, widgetsPlaced }))

	/** @description Keeps the query in the address without a new history entry for every key. */
	function remember() {
		const url = new URL(page.url.href)
		if (query.trim()) url.searchParams.set('q', query)
		else url.searchParams.delete('q')
		replaceState(url, page.state)
	}

	const back = () => (history.length > 1 ? history.back() : void goto('/settings'))
</script>

<div class="bar">
	<IconButton icon="back" label="Back" onclick={back} />
	<input
		bind:this={input}
		bind:value={query}
		type="search"
		placeholder="Search settings"
		aria-label="Search settings"
		autocomplete="off"
		spellcheck="false"
		oninput={remember}
	/>
</div>

<main class="results">
	{#if results.length}
		<SettingsGroup>
			{#each results as result (result.href + result.label)}
				<SettingRow label={result.label} detail={result.trail} onclick={() => void goto(result.href)} />
			{/each}
		</SettingsGroup>
	{:else if query.trim()}
		<p class="empty">No settings match “{query.trim()}”.</p>
	{/if}
</main>

<style>
	.bar {
		display: flex;
		align-items: center;
		gap: 4px;
		padding: calc(var(--safe-top) + 8px) 12px 8px 4px;
	}
	input {
		flex: 1;
		min-height: 48px;
		padding: 0 16px;
		border: none;
		border-radius: 999px;
		background: var(--surface-2);
		font-size: 17px;
		outline: none;
	}
	.results {
		max-width: 720px;
		margin: 0 auto;
		padding: 0 12px calc(32px + var(--safe-bottom));
	}
	.results > :global(.group) {
		margin-top: 8px;
	}
	.empty {
		margin: 24px 16px;
		color: var(--muted);
	}
</style>
