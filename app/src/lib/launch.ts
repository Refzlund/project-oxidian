/*
	Where a widget tap, a notification or a join link opens the app (`Launch`, from the native side), as
	an app path. Used on start (`takeLaunch`) and while open (the `launch` event).
*/

import type { Launch } from './native/contract'

/** The app path a launch goes to. */
export function launchPath(launch: Launch): string {
	const q = (params: Record<string, string | number | null>) => {
		const search = new URLSearchParams()
		for (const [k, v] of Object.entries(params)) if (v !== null && v !== '') search.set(k, String(v))
		const text = search.toString()
		return text ? `?${text}` : ''
	}
	switch (launch.to) {
		case 'day':
			return `/${q({ day: launch.day })}`
		case 'event':
			return `/event${q({ id: launch.fileId, o: launch.original })}`
		case 'new':
			return `/edit${q({ day: launch.day })}`
		case 'write':
			return `/write${q({ day: launch.day })}`
		case 'pick-note':
			return `/pick-note${q({ widget: launch.widgetId })}`
		case 'widget-settings':
			return `/widget-settings${q({ widget: launch.widgetId })}`
		case 'note':
			return `/note${q({ id: launch.fileId })}`
		case 'join':
			return `/join${q({ link: launch.link })}`
		case 'install':
			return '/vault/install'
	}
}
