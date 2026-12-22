<!--
	Settings · Vault and sync · Mobile data: how much the vault syncs on mobile data, at home and when travelling abroad.
	Each place has the largest file (a slider, Never … Always), a limit per hour, and a file count above which the sync
	waits for Wi-Fi. Saved into the app and every vault folder on this phone the app can write; Obsidian's own Sync
	settings show and change the same values. Notes always sync: only attachments are limited.
-->
<script lang="ts">
	import ChoiceChips from '#lib/settings/ui/ChoiceChips.svelte'
	import SettingRow from '#lib/settings/ui/SettingRow.svelte'
	import SettingsGroup from '#lib/settings/ui/SettingsGroup.svelte'
	import SettingsPage from '#lib/settings/ui/SettingsPage.svelte'
	import Slider from '#lib/settings/ui/Slider.svelte'
	import { FILES_STOPS, filesText, HOURLY_STOPS, hourlyText, networkText, type Place, PLACES, placeNow, SIZE_MARKS, SIZE_STOPS, sizeText, stopIndex } from '#lib/settings/mobile-data.ts'
	import { MobileDataScreen } from '#lib/settings/mobile-data.svelte.ts'

	const screen = new MobileDataScreen()
	$effect(() => {
		void screen.load()
	})

	/** The size slider's stop while it is dragged, per place; null when it shows what's saved. */
	let dragging = $state<Record<Place, number | null>>({ home: null, roaming: null })

	const hourlyChips = HOURLY_STOPS.map((value) => ({ value, label: hourlyText(value) }))
	const filesChips = FILES_STOPS.map((value) => ({ value, label: filesText(value) }))

	/** @description The size slider was let go: saves its stop. */
	function saveSize(place: Place, stop: number) {
		dragging[place] = null
		void screen.set(place, 'maxFileBytes', SIZE_STOPS[stop])
	}
</script>

<SettingsPage title="Mobile data">
	{#if screen.error}
		<p class="error" role="alert">{screen.error}</p>
	{:else if screen.view}
		{@const view = screen.view}
		<SettingsGroup
			footer={view.folders > 0
				? 'Notes always sync. These limit attachments, and Obsidian’s Sync settings on this phone show the same choices.'
				: 'Notes always sync. These limit attachments. Once the vault is installed or linked on this phone, Oxidian in Obsidian uses them too.'}
		>
			<SettingRow icon="globe" label="Now" detail={networkText(view.network)} />
		</SettingsGroup>

		{#each PLACES as place (place.key)}
			{@const limits = view.settings[place.key]}
			{@const savedStop = stopIndex(SIZE_STOPS, limits.maxFileBytes)}
			{@const shownStop = dragging[place.key] ?? savedStop}
			<SettingsGroup title={place.title} footer={placeNow(view.network) === place.key && view.network !== 'wifi' ? 'In use now.' : null}>
				<SettingRow label="Largest file on mobile data">
					{#snippet trailing()}<span class="value">{sizeText(SIZE_STOPS[shownStop])}</span>{/snippet}
					<Slider
						label="Largest file on mobile data, {place.title.toLowerCase()}"
						min={0}
						max={SIZE_STOPS.length - 1}
						step={1}
						value={shownStop}
						valueText={sizeText(SIZE_STOPS[shownStop])}
						marks={SIZE_MARKS}
						oninput={(stop) => (dragging[place.key] = stop)}
						onchange={(stop) => saveSize(place.key, stop)}
					/>
				</SettingRow>
				<SettingRow label="Max per hour">
					<ChoiceChips
						label="Max per hour, {place.title.toLowerCase()}"
						options={hourlyChips}
						value={HOURLY_STOPS[stopIndex(HOURLY_STOPS, limits.bytesPerHour)]}
						onchange={(value) => void screen.set(place.key, 'bytesPerHour', value)}
					/>
				</SettingRow>
				<SettingRow label="Wait for Wi-Fi when more than">
					<ChoiceChips
						label="Wait for Wi-Fi when more than this many new files, {place.title.toLowerCase()}"
						options={filesChips}
						value={FILES_STOPS[stopIndex(FILES_STOPS, limits.waitAboveFiles)]}
						onchange={(value) => void screen.set(place.key, 'waitAboveFiles', value)}
					/>
				</SettingRow>
			</SettingsGroup>
		{/each}
	{/if}
</SettingsPage>

<style>
	.value {
		font-size: 15px;
		color: var(--primary);
	}
	.error {
		margin: 0 16px 16px;
		padding: 12px 14px;
		border-radius: var(--radius-s);
		background: var(--danger-container);
		color: var(--danger);
	}
</style>
