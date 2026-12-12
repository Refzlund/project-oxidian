import { normalizePath, requestUrl } from 'obsidian'
import type OxidianPlugin from '../../../main'
import {
	currencyFetching,
	currentRates,
	isRates,
	onRatesNeeded,
	ratesAreDue,
	readEcbRates,
	retryAfterMs,
	setCurrencyFetching,
	setRates,
	ratesUrl,
	type Rates
} from './currency'

/*
	──────────────────────────────
	   Fetching currency rates
	──────────────────────────────
	The plugin side of `currency.ts`: reads the rates this device cached last time when Oxidian starts
	(no request), and fetches the European Central Bank's daily XML when a conversion asks for rates that
	are missing or a day old, while the Currency rates setting is on.

	→ KEY: the request is a plain GET of a public file, with nothing about the user or the note in it.
	→ NOTE: the cache is a file in the plugin's own folder, so each device keeps its own: answers already
	  saved in a note keep their rate anyway (see `currency.ts`).
	→ NOTE: offline, a fetch fails and the next try waits an hour (`retryAfterMs`), while the cached
	  rates go on being used; the hover says how old they are.
*/

/** The file the last rates are kept in, in the plugin's folder. */
const cacheName = 'currency-rates.json'

/**
 * @description Sets up currency rates: loads the device's cached rates, follows the Currency rates setting,
 * and fetches when a conversion needs rates. Side effects: reads (and later writes) `currency-rates.json` in
 * the plugin's folder; the hook is removed when the plugin unloads.
 */
export function registerCurrencyRates(plugin: OxidianPlugin) {
	const cachePath = normalizePath(`${plugin.manifest.dir ?? `${plugin.app.vault.configDir}/plugins/${plugin.manifest.id}`}/${cacheName}`)
	const follow = () => setCurrencyFetching(plugin.settings.data.math.currencyRates)
	follow()
	plugin.register(plugin.settings.onChange(follow))

	void loadCachedRates(plugin, cachePath).catch((error) => console.error(`Oxidian: couldn't read the cached currency rates in ${cachePath}`, error))

	let fetching = false
	let failedAt = Number.NEGATIVE_INFINITY
	onRatesNeeded(() => {
		if (fetching || !currencyFetching() || Date.now() - failedAt < retryAfterMs) return
		fetching = true
		// Never inside the evaluation that asked: it runs on, answering "no rates yet" until they arrive.
		window.setTimeout(() => {
			void fetchRates(plugin, cachePath)
				.then((fetched) => {
					if (!fetched) failedAt = Date.now()
				})
				.catch((error) => {
					// Rates arrived but couldn't be cached (a full disk): they are in use; the next start fetches again.
					console.error(`Oxidian: couldn't cache the currency rates in ${cachePath}`, error)
				})
				.finally(() => {
					fetching = false
				})
		}, 0)
	})
	plugin.register(() => onRatesNeeded(null))
}

/** Reads the cached rates, if there are any newer than what is loaded; a missing or unreadable file is no rates. */
async function loadCachedRates(plugin: OxidianPlugin, cachePath: string) {
	const adapter = plugin.app.vault.adapter
	if (!(await adapter.exists(cachePath))) return
	const text = await adapter.read(cachePath)
	const cached = parseCache(text)
	if (!cached) {
		console.warn(`Oxidian: ignoring ${cachePath}, which doesn't hold currency rates`)
		return
	}
	const loaded = currentRates()
	if (!loaded || loaded.fetchedAt < cached.fetchedAt) setRates(cached)
}

/** The cache file's rates, or null when it isn't JSON holding rates (hand-edited, cut short). */
function parseCache(text: string): Rates | null {
	let value: unknown
	try {
		value = JSON.parse(text)
	} catch (error) {
		if (error instanceof SyntaxError) return null
		throw error
	}
	return isRates(value) ? value : null
}

/**
 * Fetches the day's rates, sets them and caches them.
 * @returns whether rates arrived that aren't due again at once; a failure (offline, an error page, a changed
 *   format) is logged and answered false, as are rates older than a day another device saved with, so the
 *   caller waits before trying again
 */
async function fetchRates(plugin: OxidianPlugin, cachePath: string): Promise<boolean> {
	let text: string
	try {
		const response = await requestUrl({ url: ratesUrl, throw: false })
		if (response.status !== 200) {
			console.warn(`Oxidian: currency rates from ${ratesUrl} answered ${response.status}`)
			return false
		}
		text = response.text
	} catch (error) {
		// Offline or blocked: an expected failure, retried later; the cached rates stay in use meanwhile.
		console.warn('Oxidian: currency rates could not be fetched', error)
		return false
	}
	const rates = readEcbRates(text, Date.now())
	if (!rates) {
		console.error(`Oxidian: the currency rates from ${ratesUrl} could not be read; their format may have changed`)
		return false
	}
	setRates(rates)
	await plugin.app.vault.adapter.write(cachePath, JSON.stringify(rates))
	// Still due: a note was saved with rates of a later day than the source serves (a hand edit, another source),
	// so wait as after a failure rather than fetch again on every conversion.
	return !ratesAreDue(rates, Date.now())
}
