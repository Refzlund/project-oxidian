<!--
	Settings' main menu: the bull alone at the top, shrinking into the top bar as the page scrolls, with search
	at the top right; the paired vault; the most important problem Android is causing, if any, with its one
	fix; then the five sub-pages, each with a line on where it stands.
-->
<script lang="ts">
	import { MediaQuery } from 'svelte/reactivity'
	import { goto } from '$app/navigation'
	import AppLogo from '#lib/components/AppLogo.svelte'
	import Icon from '#lib/components/Icon.svelte'
	import IconButton from '#lib/components/IconButton.svelte'
	import type { IconName } from '#lib/components/icons.ts'
	import { call } from '#lib/native/index.ts'
	import type { WidgetKind } from '#lib/native/contract.ts'
	import { askPermission } from '#lib/settings/actions.ts'
	import { bendEasing, COLLAPSE, CURVES, HERO, heroAt, heroTransform, LOGO_BOX, STAGES, titleTransforms } from '#lib/settings/hero.ts'
	import { settleOnRelease } from '#lib/settings/hero-settle.ts'
	import { aboutSummary, calendarSummary, remindersSummary, suggestionToShow, syncedText, vaultSummary, widgetsSummary } from '#lib/settings/home.ts'
	import { updates } from '#lib/settings/updates.svelte.ts'
	import SettingRow from '#lib/settings/ui/SettingRow.svelte'
	import SettingsGroup from '#lib/settings/ui/SettingsGroup.svelte'
	import { app } from '#lib/state.svelte.ts'

	const status = $derived(app.status)

	/* ─────────────── The shrinking header ─────────────── */

	// → KEY: where the webview can tie CSS animations to the scroll, they move the header in step with the page
	//   (the script only hands them heroAt's two ends); elsewhere the script places each piece on every scroll.
	// → GOTCHA: app.css turns every animation off for reduced motion, which would freeze the header expanded.
	//   Following the finger isn't motion of its own, so then the script places it instead.
	const reducedMotion = new MediaQuery('prefers-reduced-motion: reduce')
	const scrollLinked = $derived(CSS.supports('animation-timeline: scroll()') && !reducedMotion.current)

	let width = $state(384)
	/** The title's width at its full size, measured (its transform doesn't change it). */
	let titleWidth = $state(0)
	/** How far the page has scrolled (only the script-placed header reads it). */
	let scrolled = $state(window.scrollY)

	const expanded = $derived(heroAt(0, width, titleWidth))
	const collapsed = $derived(heroAt(COLLAPSE, width, titleWidth))
	const layout = $derived(scrollLinked ? null : heroAt(scrolled, width, titleWidth))

	$effect(() => settleOnRelease(window))

	/* ─────────────── "Not now" ─────────────── */

	/** Where "Not now" keeps when each problem was put off (this phone's webview only). */
	const NOT_NOW_KEY = 'oxidian-settings-not-now'

	/** @description When each problem was last put off; a broken entry counts as never. */
	function readNotNow(): Record<string, number> {
		try {
			return JSON.parse(localStorage.getItem(NOT_NOW_KEY) ?? '{}') as Record<string, number>
		} catch (error) {
			// RECOVER: a broken entry only shows a put-off problem again.
			console.warn('[oxidian-companion] the "Not now" list was unreadable; showing every problem.', error)
			return {}
		}
	}

	let notNow = $state(readNotNow())
	const suggestion = $derived(status ? suggestionToShow(status, notNow, app.now) : null)

	/** @description Puts a problem off for a while (NOT_NOW_MS). */
	function putOff(key: string) {
		notNow = { ...notNow, [key]: Date.now() }
		localStorage.setItem(NOT_NOW_KEY, JSON.stringify(notNow))
	}

	/* ─────────────── The entries' lines ─────────────── */

	/** The widgets on the home screen, for the Widgets entry's line. */
	let placed = $state<WidgetKind[] | null>(null)

	/** @description Reads which widgets are on the home screen, for the Widgets line. */
	function loadPlaced() {
		call('placedWidgets', {}).then(
			(answer) => (placed = answer.widgets.map((w) => w.kind)),
			// REPORT: the Widgets line only goes without the list; the widgets themselves are unaffected.
			(error) => console.error('[oxidian-companion] placedWidgets failed', error)
		)
	}

	// On opening, and on coming back (a widget may have been placed or removed meanwhile).
	$effect(() => {
		loadPlaced()
		const shown = () => document.visibilityState === 'visible' && loadPlaced()
		document.addEventListener('visibilitychange', shown)
		return () => document.removeEventListener('visibilitychange', shown)
	})

	const synced = $derived(syncedText(status?.lastSync ?? null, app.today, app.clock))

	/** The sub-pages in the main menu's two cards. */
	const entries = $derived.by((): { to: string; icon: IconName; title: string; line: string }[][] => {
		if (!status) return []
		return [
			[
				{ to: 'reminders', icon: 'bell', title: 'Reminders', line: remindersSummary(status, app.prefs.snoozeMinutes) },
				{ to: 'calendar', icon: 'calendar', title: 'Calendar', line: calendarSummary(app.prefs) },
				{ to: 'widgets', icon: 'month', title: 'Widgets', line: placed ? widgetsSummary(placed) : '' }
			],
			[
				{ to: 'vault', icon: 'folder', title: 'Vault and sync', line: vaultSummary(status, synced) },
				{ to: 'about', icon: 'info', title: updates.info?.enabled || status.flavor === 'direct' ? 'Updates and about' : 'About', line: aboutSummary(status, updates.info) }
			]
		]
	})
</script>

<svelte:window onscroll={() => (scrolled = window.scrollY)} />

<!--
	The header's two ends go to the CSS animations as custom properties; `layout` (only without scroll-linked
	animations) places each piece directly instead.
-->
<header
	class="hero"
	bind:clientWidth={width}
	style:height="{HERO.bottom}px"
	style:--collapse="{COLLAPSE}px"
	style:--bull-easing={bendEasing(CURVES.bull)}
	style:--title-slide-easing={bendEasing(CURVES.titleSlide)}
	style:--caption-gone="{STAGES.caption.to * COLLAPSE}px"
	style:--divider-from="{STAGES.divider.from * COLLAPSE}px"
	style:--logo-expanded={heroTransform(expanded.logo)}
	style:--logo-collapsed={heroTransform(collapsed.logo)}
	style:--title-slide-expanded={titleTransforms(expanded.title).slide}
	style:--title-slide-collapsed={titleTransforms(collapsed.title).slide}
	style:--title-rise-expanded={titleTransforms(expanded.title).rise}
	style:--title-rise-collapsed={titleTransforms(collapsed.title).rise}
	style:--caption-expanded="translateY({expanded.caption.y}px)"
	style:--caption-collapsed="translateY({collapsed.caption.y}px)"
>
	<!-- The header's background: its bottom edge rises with the content until it is the bar's. -->
	<div class="backdrop" style:transform={layout && `translateY(${layout.height - HERO.bottom}px)`}>
		<div class="divider" style:opacity={layout?.divider}></div>
	</div>
	<div class="logo" style:width="{LOGO_BOX}px" style:height="{LOGO_BOX}px" style:transform={layout && heroTransform(layout.logo)}>
		<AppLogo tiled={false} size={LOGO_BOX} />
	</div>
	<!-- Two boxes, since the title slides left on a curve and rises steadily (hero.ts, CURVES). -->
	<div class="title-slide" style:transform={layout && titleTransforms(layout.title).slide}>
		<h1 class="title" style:font-size="{HERO.title}px" style:transform={layout && titleTransforms(layout.title).rise} bind:offsetWidth={titleWidth}>
			Settings
		</h1>
	</div>
	{#if status}
		<p
			class="caption"
			class:supporter={app.supporter}
			style:transform={layout && `translateY(${layout.caption.y}px)`}
			style:opacity={layout?.caption.opacity}
		>
			{app.supporter ? 'Thank you for supporting Project Oxidian!' : `Project Oxidian Companion · ${status.version}`}
		</p>
	{/if}
	<!-- Search stays at the top right however far the header has collapsed (centred in the bar). -->
	<div class="search"><IconButton icon="search" label="Search settings" onclick={() => void goto('/settings/search')} /></div>
</header>

<!-- Tall enough to scroll the header fully into the bar, however few entries show (as One UI does). -->
<main class="menu" style:padding-top="{HERO.bottom + 8}px" style:min-height="calc(100dvh + {COLLAPSE}px)">
	{#if status?.pairing}
		{@const pairing = status.pairing}
		<div class="card">
			<button type="button" class="vault" onclick={() => void goto('/settings/vault')}>
				<span class="avatar" aria-hidden="true">{pairing.personName.trim().charAt(0).toUpperCase() || '?'}</span>
				<span class="who">
					<span class="name">{pairing.personName}</span>
					<span class="line">Paired vault · {synced}</span>
				</span>
			</button>
		</div>
	{/if}

	{#if suggestion}
		<section class="card suggestion" aria-label={suggestion.title}>
			<div class="problem">
				<span class="warning" aria-hidden="true"><Icon name="warning" /></span>
				<span>
					<strong>{suggestion.title}</strong>
					<span class="line">{suggestion.text}</span>
				</span>
			</div>
			<div class="answers">
				<button type="button" class="not-now" onclick={() => putOff(suggestion.key)}>Not now</button>
				<button type="button" class="fix" onclick={() => void askPermission(suggestion.fix)}>{suggestion.action}</button>
			</div>
		</section>
	{/if}

	{#each entries as card, i (i)}
		<SettingsGroup>
			{#each card as entry (entry.to)}
				<SettingRow icon={entry.icon} label={entry.title} detail={entry.line} onclick={() => void goto(`/settings/${entry.to}`)} />
			{/each}
		</SettingsGroup>
	{/each}
</main>

<style>
	/*
		The header stays put while the page scrolls under it (hero.ts). It keeps its full height; its background
		rises with the content, and below the background it lets touches through to the cards.
	*/
	.hero {
		position: fixed;
		top: var(--safe-top);
		left: var(--safe-left);
		right: var(--safe-right);
		z-index: 10;
		overflow: hidden;
		pointer-events: none;
	}
	/* It takes touches, so a tap on the bar never reaches a card scrolled under it. */
	.backdrop {
		position: absolute;
		inset: 0;
		background: var(--bg);
		pointer-events: auto;
	}
	/*
		Placed by a transform from the top-left corner (heroTransform), at full size. Expanded until an animation
		or the script moves it, so no frame shows a piece at the corner before the scroll timeline first ticks.
	*/
	.logo,
	.title-slide,
	.caption {
		position: absolute;
		top: 0;
		left: 0;
		transform-origin: 0 0;
	}
	.logo {
		transform: var(--logo-expanded);
	}
	.title-slide {
		transform: var(--title-slide-expanded);
	}
	.title {
		transform: var(--title-rise-expanded);
		transform-origin: 0 0;
		margin: 0;
		font-weight: 700;
		line-height: 1.3;
		white-space: nowrap;
	}
	.caption {
		transform: var(--caption-expanded);
		right: 0;
		margin: 0;
		padding: 0 16px;
		text-align: center;
		font-size: 13px;
		color: var(--muted);
	}
	.caption.supporter {
		color: #f2cf73;
		font-weight: 600;
	}
	.search {
		position: absolute;
		top: 6px;
		right: 4px;
		pointer-events: auto;
	}
	.divider {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		border-top: 1px solid color-mix(in srgb, var(--outline) 70%, transparent);
		opacity: 0;
	}

	/*
		Scroll-linked: each piece goes from its expanded end to its collapsed one over the first --collapse px of
		scroll (the fades over their STAGES), holding either end outside it, the bull and the title's slide on
		hero.ts' CURVES as easings. The same condition as the script's `scrollLinked`.
		→ GOTCHA: `animation-timeline` and `animation-timing-function` after the `animation` shorthand, which
		  resets them.
	*/
	@supports (animation-timeline: scroll()) {
		@media (prefers-reduced-motion: no-preference) {
			.backdrop {
				animation: backdrop-rise linear both;
				animation-timeline: scroll(root block);
				animation-range: 0px var(--collapse);
			}
			.divider {
				animation: fade-in linear both;
				animation-timeline: scroll(root block);
				animation-range: var(--divider-from) var(--collapse);
			}
			.logo {
				animation: logo-collapse both;
				animation-timing-function: var(--bull-easing);
				animation-timeline: scroll(root block);
				animation-range: 0px var(--collapse);
			}
			.title-slide {
				animation: title-slide both;
				animation-timing-function: var(--title-slide-easing);
				animation-timeline: scroll(root block);
				animation-range: 0px var(--collapse);
			}
			.title {
				animation: title-rise linear both;
				animation-timeline: scroll(root block);
				animation-range: 0px var(--collapse);
			}
			.caption {
				animation:
					caption-rise linear both,
					fade-out linear both;
				animation-timeline: scroll(root block), scroll(root block);
				animation-range:
					0px var(--collapse),
					0px var(--caption-gone);
			}
		}
	}
	@keyframes backdrop-rise {
		to {
			transform: translateY(calc(-1 * var(--collapse)));
		}
	}
	@keyframes logo-collapse {
		from {
			transform: var(--logo-expanded);
		}
		to {
			transform: var(--logo-collapsed);
		}
	}
	@keyframes title-slide {
		from {
			transform: var(--title-slide-expanded);
		}
		to {
			transform: var(--title-slide-collapsed);
		}
	}
	@keyframes title-rise {
		from {
			transform: var(--title-rise-expanded);
		}
		to {
			transform: var(--title-rise-collapsed);
		}
	}
	@keyframes caption-rise {
		from {
			transform: var(--caption-expanded);
		}
		to {
			transform: var(--caption-collapsed);
		}
	}
	@keyframes fade-in {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}
	@keyframes fade-out {
		to {
			opacity: 0;
		}
	}
	.menu {
		max-width: 720px;
		margin: 0 auto;
		padding: 0 12px calc(32px + var(--safe-bottom));
	}
	.card {
		margin-top: 12px;
		border-radius: 26px;
		background: var(--surface);
		overflow: hidden;
	}
	.menu > :global(.group) {
		margin-top: 12px;
	}
	.vault {
		display: flex;
		align-items: center;
		gap: 16px;
		width: 100%;
		padding: 18px;
		border: none;
		background: transparent;
		text-align: left;
		cursor: pointer;
	}
	.vault:active {
		background: var(--surface-2);
	}
	.avatar {
		display: grid;
		place-items: center;
		flex: none;
		width: 56px;
		height: 56px;
		border-radius: 50%;
		background: #b48cff;
		color: #16161a;
		font-size: 24px;
		font-weight: 700;
	}
	.who {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.name {
		font-size: 19px;
		font-weight: 600;
	}
	.line {
		display: block;
		font-size: 14px;
		color: var(--muted);
	}
	.problem {
		display: flex;
		gap: 14px;
		padding: 20px 22px 0;
	}
	.problem strong {
		display: block;
		font-size: 17px;
		font-weight: 600;
	}
	.warning {
		flex: none;
		color: var(--warning);
	}
	.answers {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
		padding: 8px 12px 10px;
	}
	.answers button {
		min-height: 44px;
		padding: 0 14px;
		border: none;
		border-radius: 999px;
		background: transparent;
		font-size: 15px;
		font-weight: 600;
		cursor: pointer;
	}
	.not-now {
		color: var(--muted);
	}
	.fix {
		color: var(--primary);
	}
</style>
