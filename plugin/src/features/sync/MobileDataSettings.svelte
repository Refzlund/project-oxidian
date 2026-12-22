<script lang="ts">
	import { Notice, Platform } from 'obsidian'
	import {
		MOBILE_FILES_STOPS,
		MOBILE_HOUR_STOPS,
		MOBILE_SIZE_STOPS,
		nearestStop,
		type MobileDataLimits,
		type MobileDataSettings
	} from '@oxidian/protocol'
	import SettingItem from '../../ui/SettingItem.svelte'
	import Slider from '../../ui/Slider.svelte'
	import Dropdown from '../../ui/Dropdown.svelte'
	import type { SyncController } from './index'
	import { filesLabel, hourLabel, sizeLabel, waitingText } from './mobile-data'

	interface Props {
		sync: SyncController
	}

	let { sync }: Props = $props()

	/** The limits as the file holds them (null: not read yet, or unreadable). */
	let limits = $state<MobileDataSettings | null>(null)
	let tick = $state(0)
	$effect(() => sync.onChange(() => tick++))
	$effect(() => {
		void sync
			.mobileData()
			.then((read) => (limits = read))
			// RECOVER: shown as unreadable (the controls stay hidden); the engine reports the same when it reads it.
			.catch((e) => new Notice(`Sync: couldn't read the mobile-data limits: ${e instanceof Error ? e.message : String(e)}`))
	})
	const network = $derived.by(() => {
		void tick
		return sync.networkNow()
	})
	const waiting = $derived.by(() => {
		void tick
		return waitingText(sync.waitingForWifi().values())
	})
	// They limit only a phone: on a computer they're shown, not changed.
	const editable = Platform.isMobile

	const PLACES = [
		{ key: 'home', name: 'At home' },
		{ key: 'roaming', name: 'When travelling abroad' }
	] as const

	async function change(place: 'home' | 'roaming', field: Partial<MobileDataLimits>) {
		if (!limits) return
		const next = { home: limits.home, roaming: limits.roaming, [place]: { ...limits[place], ...field } }
		try {
			limits = await sync.setMobileData(next)
		} catch (e) {
			new Notice(`Sync: couldn't save the mobile-data limits: ${e instanceof Error ? e.message : String(e)}`)
		}
	}

	/** A dropdown's value for a stop (its options are strings). */
	const key = (stop: string | number) => String(stop)
</script>

<SettingItem
	name="Mobile data"
	heading
	description={editable
		? 'What syncs on this phone over mobile data. Notes always sync, and a file you open or restore always comes. The Oxidian app shares these limits.'
		: 'These limits hold on a phone: set them in Obsidian on the phone, or in the Oxidian app. A computer always syncs everything.'}
/>
{#if waiting}
	<SettingItem name="Waiting" description={waiting} />
{/if}
{#if network.stale}
	<SettingItem name="Roaming unknown: open the Oxidian app" description="The app hasn't said lately whether this phone is abroad, so the stricter of the two limits holds." />
{/if}
{#if limits}
	{#each PLACES as place (place.key)}
		{@const current = limits[place.key]}
		<SettingItem name={place.name} heading />
		<SettingItem name="Largest file" description="Files larger than this wait for Wi-Fi.">
			{#if editable}
				<Slider
					label={`Largest file, ${place.name.toLowerCase()}`}
					min={0}
					max={MOBILE_SIZE_STOPS.length - 1}
					step={1}
					value={nearestStop(MOBILE_SIZE_STOPS, current.maxFileBytes)}
					format={(i) => sizeLabel(i === nearestStop(MOBILE_SIZE_STOPS, current.maxFileBytes) ? current.maxFileBytes : MOBILE_SIZE_STOPS[i])}
					onchange={(i) => void change(place.key, { maxFileBytes: MOBILE_SIZE_STOPS[i] })}
				/>
			{:else}
				<span>{sizeLabel(current.maxFileBytes)}</span>
			{/if}
		</SettingItem>
		<SettingItem name="Max per hour" description="Files sent and received together, in any hour.">
			{#if editable}
				<Dropdown
					label={`Max per hour, ${place.name.toLowerCase()}`}
					value={key(MOBILE_HOUR_STOPS[nearestStop(MOBILE_HOUR_STOPS, current.bytesPerHour)])}
					options={MOBILE_HOUR_STOPS.map((stop) => ({ value: key(stop), label: hourLabel(stop) }))}
					onchange={(v) => void change(place.key, { bytesPerHour: MOBILE_HOUR_STOPS.find((stop) => key(stop) === v)! })}
				/>
			{:else}
				<span>{hourLabel(current.bytesPerHour)}</span>
			{/if}
		</SettingItem>
		<SettingItem name="Wait for Wi-Fi when new files are" description="A pile of new files (pictures dropped in, say) waits for Wi-Fi, all of it.">
			{#if editable}
				<Dropdown
					label={`Wait for Wi-Fi when new files are, ${place.name.toLowerCase()}`}
					value={key(MOBILE_FILES_STOPS[nearestStop(MOBILE_FILES_STOPS, current.waitAboveFiles)])}
					options={MOBILE_FILES_STOPS.map((stop) => ({ value: key(stop), label: filesLabel(stop) }))}
					onchange={(v) => void change(place.key, { waitAboveFiles: MOBILE_FILES_STOPS.find((stop) => key(stop) === v)! })}
				/>
			{:else}
				<span>{filesLabel(current.waitAboveFiles)}</span>
			{/if}
		</SettingItem>
	{/each}
{/if}
