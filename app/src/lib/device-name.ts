/*
	This phone's starting name, as Obsidian will list it, for the pairing and join screens.
*/

/**
 * @description A starting device name from the phone's user agent ("Pixel 8"), or "Phone".
 * @param userAgent - the WebView's user agent (`navigator.userAgent`)
 */
export function defaultDeviceName(userAgent: string = navigator.userAgent): string {
	// A WebView's agent reads "Android 16; Pixel 8 Build/BE2A.250530.026; wv": the model ends at " Build/".
	const model = /Android [\d.]+; ([^;)]+)/.exec(userAgent)?.[1]?.replace(/\s+Build\/.*$/, '').trim()
	return model && model !== 'K' ? model : 'Phone'
}
