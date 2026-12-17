<!--
	Settings · Widgets: the widgets on the home screen, each a way to its own settings (needed where a home
	screen offers no Settings on the widget itself), and a button per kind to put one there.
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import Icon from '#lib/components/Icon.svelte'
	import type { IconName } from '#lib/components/icons.ts'
	import { call } from '#lib/native/index.ts'
	import type { WidgetKind, WidgetOptions } from '#lib/native/contract.ts'
	import { notices } from '#lib/notices.svelte.ts'
	import { WIDGET_NAMES, WIDGET_ORDER } from '#lib/settings/home.ts'
	import { widgetLine } from '#lib/settings/widget-options.ts'
	import SettingRow from '#lib/settings/ui/SettingRow.svelte'
	import SettingsGroup from '#lib/settings/ui/SettingsGroup.svelte'
	import SettingsPage from '#lib/settings/ui/SettingsPage.svelte'

	/** Each kind's icon, as the main menu draws widgets. */
	const ICON: Record<WidgetKind, IconName> = { list: 'list', month: 'month', strip: 'split', note: 'notes', day: 'calendar' }

	/** A widget on the home screen, with its settings once read. */
	interface Placed {
		widgetId: number
		kind: WidgetKind
		options: WidgetOptions | null
	}

	let placed = $state<Placed[]>([])

	/**
	 * @description Reads the widgets on the home screen, then each one's settings for its line.
	 * → REPORT: the list (or a line) only stays as it was; the widgets themselves are unaffected.
	 */
	async function loadPlaced() {
		try {
			const { widgets } = await call('placedWidgets', {})
			placed = widgets.map((w) => ({ ...w, options: placed.find((p) => p.widgetId === w.widgetId)?.options ?? null }))
			const read = await Promise.all(
				widgets.map((w) =>
					call('widgetOptions', { widgetId: w.widgetId }).catch((error: unknown) => {
						// RECOVER: that widget's row goes without its line.
						console.error('[oxidian-companion] widgetOptions failed', error)
						return null
					})
				)
			)
			placed = widgets.map((w, i) => ({ ...w, options: read[i] }))
		} catch (error) {
			console.error('[oxidian-companion] placedWidgets failed', error)
		}
	}

	// On opening, and on coming back (a widget may have been placed or removed meanwhile).
	$effect(() => {
		void loadPlaced()
		const shown = () => {
			if (document.visibilityState === 'visible') void loadPlaced()
		}
		document.addEventListener('visibilitychange', shown)
		return () => document.removeEventListener('visibilitychange', shown)
	})

	/** @description A widget's name, numbered when there are several of its kind ("Schedule 2"). */
	function nameOf(widget: Placed): string {
		const same = placed.filter((w) => w.kind === widget.kind)
		return WIDGET_NAMES[widget.kind] + (same.length > 1 ? ` ${same.indexOf(widget) + 1}` : '')
	}

	/**
	 * @description Asks the home screen to place a widget; says so when this home screen can't.
	 * → REPORT: a failed request is said in a notice.
	 */
	async function addWidget(kind: WidgetKind) {
		try {
			const { asked } = await call('addWidget', { kind })
			if (!asked) notices.show('This home screen can’t add widgets for apps. Long-press the home screen and choose Widgets instead.')
		} catch (error) {
			console.error('[oxidian-companion] addWidget failed', error)
			notices.show('The widget couldn’t be added.', { tone: 'error' })
		}
	}
</script>

<SettingsPage title="Widgets">
	{#if placed.length}
		<SettingsGroup title="Each widget’s settings" footer="On Android 12 and later you can also long-press a widget and choose Settings.">
			{#each placed as widget (widget.widgetId)}
				<SettingRow icon={ICON[widget.kind]} label={nameOf(widget)} detail={widget.options ? widgetLine(widget.options) : null} onclick={() => void goto(`/widget-settings?widget=${widget.widgetId}`)} />
			{/each}
		</SettingsGroup>
	{/if}

	<SettingsGroup title="Add a widget" footer={placed.length ? null : 'Or long-press the home screen and choose Widgets.'}>
		<div class="adders">
			{#each WIDGET_ORDER as kind (kind)}
				<button type="button" class="adder" onclick={() => void addWidget(kind)}><Icon name="plus" size={18} />{WIDGET_NAMES[kind]}</button>
			{/each}
		</div>
	</SettingsGroup>
</SettingsPage>

<style>
	.adders {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		padding: 18px 22px;
	}
	.adder {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 40px;
		padding: 0 16px 0 12px;
		border: 1px solid var(--outline);
		border-radius: 999px;
		background: transparent;
		color: var(--primary);
		font-size: 15px;
		font-weight: 600;
		cursor: pointer;
	}
</style>
