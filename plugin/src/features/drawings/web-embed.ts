/*
	Web pages in drawings, the part that needs no Obsidian: whether pasted text is a web address, and the
	frame (`<iframe>`) address, size and permissions that show it. Many sites refuse to be framed, so known
	services are turned into their official embed address; anything else is framed as it is and may refuse.

	→ KEY: only http(s) is ever embedded, and every id copied out of an address is checked against the
	  service's id shape (or encoded) before it goes into an embed address, so a crafted address can't
	  steer the frame to another path, host or scheme. An address that fails the check shows as a plain site.
	→ NOTE: each embed format was checked on 2026-12-12 against the service's oEmbed answer or docs, and its
	  frame headers (`X-Frame-Options`, CSP `frame-ancestors`) fetched as an iframe would fetch them.
	→ GOTCHA: Obsidian's own origin is `app://obsidian.md`. A service that only allows framing by named
	  `https://` sites (Twitch, Wikipedia) refuses it, so those show as plain sites (known: false).
*/

/** How a web address shows in a drawing. */
export interface WebEmbed {
	/** The address the frame loads. */
	src: string
	/** The address as a page, for opening in the browser (tracking parameters removed). */
	page: string
	/** The service, for the frame's title and the menu ('YouTube', 'Pinterest', …), or the site's host name. */
	provider: string
	/** The size a new frame first gets, in drawing units (the service's natural shape: 16:9 video, a tall pin, …). */
	size: { w: number; h: number }
	/** Whether the service is known to allow framing (false: a plain site, which may refuse; the canvas then offers to open it in the browser). */
	known: boolean
	/** The iframe `allow` attribute the service needs (autoplay, fullscreen, encrypted-media, …), or ''. */
	allow: string
}

/** Whether text is a web address worth embedding (http/https, a host with a dot or localhost). Accepts surrounding whitespace and `<…>`. */
export function isWebAddress(text: string): boolean {
	return parseWebAddress(text) !== null
}

/** The frame for a web address; null when it isn't one. */
export function webEmbed(url: string): WebEmbed | null {
	const address = parseWebAddress(url)
	if (!address) return null

	const host = bareHost(address.hostname)
	const page = withoutTracking(address)
	const service = services.find((candidate) => candidate.hosts(host))
	const framed = service?.frame(address, host)
	if (framed) return { ...framed, page }

	return { src: page, page, provider: address.hostname.replace(/^www\./, ''), size: { ...plainSize }, known: false, allow: '' }
}

/** The size a plain site's frame first gets. */
const plainSize = { w: 640, h: 480 }

/*
	──────────────────────────────
	       Reading the address
	──────────────────────────────
*/

/**
 * The address in pasted text, or null when the text isn't a single http(s) address. A bare `www.` address
 * counts (as https); other scheme-less text doesn't, so a note name like `plan.md` never becomes a site.
 */
function parseWebAddress(text: string): URL | null {
	let trimmed = text.trim()
	if (trimmed.startsWith('<') && trimmed.endsWith('>')) trimmed = trimmed.slice(1, -1).trim()
	if (!trimmed || /\s/.test(trimmed)) return null
	if (/^www\./i.test(trimmed)) trimmed = `https://${trimmed}`

	// The scheme is checked on the text before parsing, so `javascript:`, `data:` and `file:` never get as far as a URL.
	if (!/^https?:\/\//i.test(trimmed) || !URL.canParse(trimmed)) return null
	const address = new URL(trimmed)

	// An address carrying a user name or password is a phishing shape (`https://youtube.com@evil.example/`), never worth framing.
	if (address.username || address.password) return null

	const host = address.hostname
	const hasDomain = host.includes('.') && host.split('.').every(Boolean)
	return host === 'localhost' || hasDomain ? address : null
}

/** A host name without the `www.`, `m.` or `mobile.` that services add for the same pages. */
function bareHost(hostname: string): string {
	return hostname.toLowerCase().replace(/^(www|m|mobile)\./, '')
}

/** Query parameters that only track where a link was shared from. */
const trackingParam = /^(utm_.*|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|igsh)$/i

/** The address with its tracking parameters removed. */
function withoutTracking(address: URL): string {
	const clean = new URL(address.href)
	for (const key of [...clean.searchParams.keys()]) if (trackingParam.test(key)) clean.searchParams.delete(key)
	return clean.href
}

/** An address's path, split into its non-empty segments (still percent-encoded). */
function segments(address: URL): string[] {
	return address.pathname.split('/').filter(Boolean)
}

/** A path segment decoded for reading, or null when its percent-encoding is broken. */
function decoded(segment: string): string | null {
	try {
		return decodeURIComponent(segment.replace(/\+/g, ' '))
	} catch (error) {
		// A malformed `%` escape is user input, not a bug: the address just doesn't name a place we can read.
		if (error instanceof URIError) return null
		throw error
	}
}

/**
 * A start time in seconds from a `t=`/`start=` value: `90`, `90s`, `1m30s`, `1h2m3s`. Null when there's
 * none, it's zero, or it isn't one of those shapes.
 */
function startSeconds(value: string | null | undefined): number | null {
	if (!value) return null
	const parts = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(value)
	if (!parts || (!parts[1] && !parts[2] && !parts[3])) return null

	const seconds = Number(parts[1] ?? 0) * 3600 + Number(parts[2] ?? 0) * 60 + Number(parts[3] ?? 0)
	return seconds > 0 ? seconds : null
}

/** A parameter from an address's `#a=b&c=d` fragment (YouTube and Vimeo put start times there). */
function fragmentParam(address: URL, key: string): string | null {
	return new URLSearchParams(address.hash.slice(1)).get(key)
}

/*
	──────────────────────────────
	        Known services
	──────────────────────────────
	One entry per service: which hosts are its, and how its addresses become embed addresses. A service
	answering null for a shape it doesn't embed sends the address to the plain-site frame.
*/

/** A service whose addresses can be turned into a frame that allows embedding. */
interface Service {
	/** Whether a host name (lower case, without `www.`/`m.`) belongs to the service. */
	hosts: (host: string) => boolean
	/** The frame for one of the service's addresses; null for a shape it can't embed. */
	frame: (address: URL, host: string) => Omit<WebEmbed, 'page'> | null
}

/** A known service's frame. */
function known(provider: string, src: URL | string, w: number, h: number, allow = ''): Omit<WebEmbed, 'page'> {
	return { src: String(src), provider, size: { w, h }, known: true, allow }
}

/** A host test matching exactly these names. */
function hostIs(...names: string[]): (host: string) => boolean {
	return (host) => names.includes(host)
}

/** The `allow` list YouTube's own oEmbed iframe carries, plus fullscreen (which oEmbed grants by attribute). */
const videoAllow = 'accelerometer; autoplay; clipboard-write; encrypted-media; fullscreen; gyroscope; picture-in-picture; web-share'

/** A YouTube video id: always 11 URL-safe base64 characters. */
const youTubeId = /^[A-Za-z0-9_-]{11}$/

/** A YouTube playlist id. */
const youTubeList = /^[A-Za-z0-9_-]{2,64}$/

/** The page Obsidian frames YouTube through (it gives the player an https page to sit in). */
const obsidianYouTube = 'https://releases.obsidian.md/youtube'

/**
 * YouTube: watch, youtu.be, shorts, live, embed and playlist addresses, with a start time. Frames load
 * through Obsidian's own YouTube page, as Obsidian's `![](https://youtube.com/…)` embeds do: YouTube
 * refuses to play in a frame on Obsidian's `app://` page ("This video is unavailable"), including from
 * `youtube-nocookie.com` (seen in Obsidian 1.15.1). That page takes `v` (a video id, or `videoseries` with
 * `list` for a playlist), `list` and `start`.
 */
function youTube(address: URL, host: string): Omit<WebEmbed, 'page'> | null {
	const path = segments(address)
	const list = address.searchParams.get('list')
	if (list !== null && !youTubeList.test(list)) return null

	const isPlaylist = path[0] === 'playlist' || (path[0] === 'embed' && path[1] === 'videoseries')
	if (isPlaylist) {
		if (!list) return null
		const src = new URL(obsidianYouTube)
		src.searchParams.set('v', 'videoseries')
		src.searchParams.set('list', list)
		return known('YouTube', src, 640, 360, videoAllow)
	}

	let id: string | null | undefined
	if (host === 'youtu.be') id = path[0]
	else if (path[0] === 'watch') id = address.searchParams.get('v')
	else if (['shorts', 'live', 'embed', 'v'].includes(path[0] ?? '')) id = path[1]
	if (!id || !youTubeId.test(id)) return null

	const src = new URL(obsidianYouTube)
	src.searchParams.set('v', id)
	if (list) src.searchParams.set('list', list)
	const start = startSeconds(address.searchParams.get('t') ?? address.searchParams.get('start') ?? fragmentParam(address, 't'))
	if (start) src.searchParams.set('start', String(start))

	const isShort = path[0] === 'shorts'
	return isShort ? known('YouTube', src, 315, 560, videoAllow) : known('YouTube', src, 640, 360, videoAllow)
}

/** Vimeo: `vimeo.com/<id>`, unlisted `vimeo.com/<id>/<hash>` (→ `h=`), channel/group/showcase pages and player addresses, with `#t=`. */
function vimeo(address: URL, host: string): Omit<WebEmbed, 'page'> | null {
	const path = segments(address)
	const at = host === 'player.vimeo.com' ? (path[0] === 'video' ? 1 : -1) : path.findIndex((part) => /^\d+$/.test(part))
	const id = path[at]
	if (at < 0 || !id || !/^\d+$/.test(id)) return null

	const next = path[at + 1]
	const hash = next && /^[0-9a-f]+$/i.test(next) ? next : address.searchParams.get('h')
	if (hash !== null && !/^[0-9a-f]+$/i.test(hash)) return null

	const src = new URL(`https://player.vimeo.com/video/${id}`)
	if (hash) src.searchParams.set('h', hash)
	const start = startSeconds(fragmentParam(address, 't'))
	if (start) src.hash = `t=${start}s`
	return known('Vimeo', src, 640, 360, 'autoplay; fullscreen; picture-in-picture; clipboard-write; encrypted-media; web-share')
}

/**
 * Pinterest pins on any country domain (`pinterest.co.uk`, `de.pinterest.com`, …), framed by Pinterest's
 * own oEmbed widget. `pin.it` short links can't be resolved without a network request, so they aren't hosts
 * here and show as a plain site.
 */
function pinterest(address: URL): Omit<WebEmbed, 'page'> | null {
	const path = segments(address)
	const id = path[0] === 'pin' ? /^(?:.*--)?(\d+)$/.exec(path[1] ?? '')?.[1] : undefined
	if (!id) return null
	return known('Pinterest', `https://assets.pinterest.com/ext/embed.html?id=${id}`, 345, 600)
}

/** The Spotify kinds of page that have an embed player. */
const spotifyKinds = ['track', 'album', 'playlist', 'episode', 'show', 'artist']

/** Spotify: track, album, playlist, episode, show and artist pages (locale prefixes like `intl-de` dropped). */
function spotify(address: URL): Omit<WebEmbed, 'page'> | null {
	const path = segments(address).filter((part) => !/^intl-[a-z-]+$/i.test(part) && part !== 'embed')
	const [kind, id] = path
	if (!kind || !spotifyKinds.includes(kind) || !id || !/^[A-Za-z0-9]{22}$/.test(id)) return null

	// Spotify's compact player (152 high) suits one track or episode; lists get the tall one with a track list.
	const height = kind === 'track' || kind === 'episode' ? 152 : 352
	const allow = 'autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture'
	return known('Spotify', `https://open.spotify.com/embed/${kind}/${id}`, 400, height, allow)
}

/** SoundCloud's own top-level pages, which aren't a user's tracks. */
const soundCloudPages = [
	'discover', 'search', 'stream', 'upload', 'you', 'charts', 'pages', 'settings',
	'messages', 'notifications', 'feed', 'people', 'terms-of-use', 'jobs', 'imprint', 'popular'
]

/** SoundCloud: a track (`user/track`, private `user/track/s-…`) or a set (`user/sets/name`), played by its widget. */
function soundCloud(address: URL): Omit<WebEmbed, 'page'> | null {
	const path = segments(address)
	if (path.length < 2 || soundCloudPages.includes(path[0] ?? '')) return null
	if (!path.every((part) => /^[A-Za-z0-9_-]+$/.test(part))) return null

	const isSet = path[1] === 'sets'
	const kept = isSet ? path.slice(0, 3) : path.slice(0, path[2]?.startsWith('s-') ? 3 : 2)
	if (isSet && kept.length < 3) return null

	const src = new URL('https://w.soundcloud.com/player/')
	src.searchParams.set('url', `https://soundcloud.com/${kept.join('/')}`)
	return known('SoundCloud', src, 640, isSet ? 450 : 166, 'autoplay; encrypted-media')
}

/** Loom: a share (or embed) link, whose id is the 32 hex digits at its end (after any title words). */
function loom(address: URL): Omit<WebEmbed, 'page'> | null {
	const path = segments(address)
	const id = path[0] === 'share' || path[0] === 'embed' ? /([0-9a-f]{32})$/.exec(path[1] ?? '')?.[1] : undefined
	if (!id) return null
	return known('Loom', `https://www.loom.com/embed/${id}`, 640, 360, 'fullscreen')
}

/** Figma's kinds of file, by the word in their address, and the word their embed address uses. */
const figmaKinds: Record<string, string> = { file: 'design', design: 'design', proto: 'proto', board: 'board', slides: 'slides', deck: 'deck' }

/**
 * Figma design, prototype, FigJam, Slides and deck files, through Figma's current embed host
 * (`embed.figma.com/<kind>/<key>`; the older `figma.com/embed?url=` form is deprecated). Branch addresses
 * show as a plain site, since which key they embed under isn't documented.
 */
function figma(address: URL): Omit<WebEmbed, 'page'> | null {
	const [word, key, after] = segments(address)
	const kind = word ? figmaKinds[word] : undefined
	if (!kind || !key || !/^[A-Za-z0-9]+$/.test(key) || after === 'branch') return null

	const src = new URL(`https://embed.figma.com/${kind}/${key}`)
	src.searchParams.set('embed-host', 'oxidian')
	const node = address.searchParams.get('node-id')
	if (node && /^[\w:-]+$/.test(node)) src.searchParams.set('node-id', node)
	return known('Figma', src, 800, 450, 'fullscreen')
}

/** Google's own country domains (`google.com`, `google.de`, `google.co.uk`, `google.com.au`). */
const googleDomain = /^google\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/

/** Where a Maps address is centred: `@lat,lng` and, when it says, its zoom (`,15z`). */
const mapsCentre = /^@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,(\d+(?:\.\d+)?)z)?/

/**
 * Google Maps: searches (`?q=`), places, and centred views, framed through the key-less `output=embed`
 * form, which Google answers with a redirect to its frameable `/maps/embed?pb=…`; a `/maps/embed?pb=`
 * address is kept as it is. The documented Maps Embed API needs an API key, so `output=embed` is
 * undocumented and could stop working. Directions and short `maps.app.goo.gl` links show as a plain site.
 */
function googleMaps(address: URL, host: string): Omit<WebEmbed, 'page'> | null {
	const path = segments(address)
	const rest = path[0] === 'maps' ? path.slice(1) : path
	if (!host.startsWith('maps.') && path[0] !== 'maps') return null

	const pb = address.searchParams.get('pb')
	if (rest[0] === 'embed' && pb) {
		const src = new URL('https://www.google.com/maps/embed')
		src.searchParams.set('pb', pb)
		return known('Google Maps', src, 600, 450, 'fullscreen')
	}

	const named = rest[0] === 'place' || rest[0] === 'search' ? decoded(rest[1] ?? '') : null
	const query = address.searchParams.get('q') ?? named
	const centre = rest.map((part) => mapsCentre.exec(part)).find(Boolean)
	if (!query && !centre) return null

	const src = new URL('https://www.google.com/maps')
	if (query) src.searchParams.set('q', query)
	if (centre) src.searchParams.set('ll', `${centre[1]},${centre[2]}`)
	if (centre?.[3]) src.searchParams.set('z', String(Math.round(Number(centre[3]))))
	src.searchParams.set('output', 'embed')
	return known('Google Maps', src, 600, 450, 'fullscreen')
}

/** Google's editors, by the word in their address: name, the embed for a published file, and a frame size. */
const googleEditors: Record<string, { name: string; published: string; w: number; h: number }> = {
	document: { name: 'Google Docs', published: 'pub?embedded=true', w: 640, h: 800 },
	spreadsheets: { name: 'Google Sheets', published: 'pubhtml?widget=true&headers=false', w: 800, h: 500 },
	presentation: { name: 'Google Slides', published: 'embed', w: 960, h: 569 },
	forms: { name: 'Google Forms', published: 'viewform?embedded=true', w: 640, h: 800 }
}

/**
 * Google Docs, Sheets, Slides and Forms. A shared file shows through `/preview` (read-only, no editor
 * chrome); a published one (`/d/e/<id>/…`) through its publish-to-web embed. Either way only what the
 * viewer may open shows: a private file asks to sign in to Google inside the frame.
 */
function googleDocs(address: URL): Omit<WebEmbed, 'page'> | null {
	const path = segments(address)
	const editor = googleEditors[path[0] ?? '']
	const at = path.indexOf('d')
	if (!editor || at < 0) return null

	const isPublished = path[at + 1] === 'e'
	const id = path[at + (isPublished ? 2 : 1)]
	if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) return null

	const base = `https://docs.google.com/${path[0]}/d/`
	if (isPublished) return known(editor.name, `${base}e/${id}/${editor.published}`, editor.w, editor.h)
	// A form's shareable (responder) address is always a published one; `/forms/d/<id>` is its editor.
	if (path[0] === 'forms') return null
	return known(editor.name, `${base}${id}/preview`, editor.w, editor.h)
}

/** Google Drive files (`/file/d/<id>/view`, `/open?id=`), shown by Drive's own preview frame. */
function googleDrive(address: URL): Omit<WebEmbed, 'page'> | null {
	const path = segments(address)
	const id = path[0] === 'file' && path[1] === 'd' ? path[2] : path[0] === 'open' ? address.searchParams.get('id') : null
	if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) return null
	return known('Google Drive', `https://drive.google.com/file/d/${id}/preview`, 640, 480, 'autoplay')
}

/** CodePen: a pen's editor, full, details or presentation page, as its result-first embed. */
function codePen(address: URL): Omit<WebEmbed, 'page'> | null {
	const [user, view, id] = segments(address)
	const isPen = ['pen', 'full', 'details', 'pres', 'embed'].includes(view ?? '')
	if (!isPen || !user || !/^[A-Za-z0-9_-]+$/.test(user) || !id || !/^[A-Za-z0-9]+$/.test(id)) return null
	return known('CodePen', `https://codepen.io/${user}/embed/${id}?default-tab=result`, 800, 450, 'fullscreen')
}

/** CodeSandbox sandboxes (`/s/<id>`, `/p/sandbox/<id>`, `/embed/<id>`), as the documented `/embed/<id>`. */
function codeSandbox(address: URL): Omit<WebEmbed, 'page'> | null {
	const path = segments(address)
	const id = path[0] === 's' || path[0] === 'embed' ? path[1] : path[0] === 'p' && path[1] === 'sandbox' ? path[2] : undefined
	if (!id || !/^[A-Za-z0-9-]+$/.test(id)) return null
	return known('CodeSandbox', `https://codesandbox.io/embed/${id}`, 800, 500)
}

/**
 * Twitch: its player must be told the embedding site (`parent=`), and answers with CSP
 * `frame-ancestors https://<parent>`. Obsidian's origin is `app://obsidian.md`, which no `https://` source
 * matches, so the player always refuses: Twitch shows as a plain site, named, for opening in the browser.
 */
function twitch(address: URL): Omit<WebEmbed, 'page'> {
	return { src: withoutTracking(address), provider: 'Twitch', size: { ...plainSize }, known: false, allow: '' }
}

/** Dailymotion: video pages (`/video/<id>_title`), `dai.ly/<id>` and embeds, as its current `geo` player (what its oEmbed gives). */
function dailymotion(address: URL, host: string): Omit<WebEmbed, 'page'> | null {
	const path = segments(address)
	const at = path.indexOf('video')
	let raw: string | null | undefined
	if (host === 'dai.ly') raw = path[0]
	else if (host === 'geo.dailymotion.com') raw = address.searchParams.get('video')
	else if (at >= 0) raw = path[at + 1]

	// Old video addresses carry the title after an underscore: `/video/x8abc12_my-title`.
	const id = raw?.split('_')[0]
	if (!id || !/^x[0-9a-z]+$/i.test(id)) return null
	return known('Dailymotion', `https://geo.dailymotion.com/player.html?video=${id}`, 640, 360, 'autoplay; fullscreen; picture-in-picture; web-share')
}

/**
 * TikTok videos (`/@user/video/<id>`, old `/embed/v2/<id>`), as the `player/v1` frame TikTok's oEmbed gives
 * today. Short `vm.tiktok.com` links can't be resolved offline and show as a plain site.
 */
function tikTok(address: URL): Omit<WebEmbed, 'page'> | null {
	const path = segments(address)
	const at = path.findIndex((part) => part === 'video' || part === 'v2' || part === 'v1' || part === 'embed')
	const id = path.slice(at + 1).find((part) => /^\d+$/.test(part))
	if (at < 0 || !id) return null
	return known('TikTok', `https://www.tiktok.com/player/v1/${id}`, 325, 578, videoAllow)
}

/**
 * Instagram posts and reels (`/p/<code>`, `/reel/<code>`, `/tv/<code>`, also under a user name), through
 * the `/embed/` page Instagram's embed script frames. Instagram's documented oEmbed needs an app token,
 * so this page is the key-less route; it allows framing when fetched as a frame.
 */
function instagram(address: URL): Omit<WebEmbed, 'page'> | null {
	const path = segments(address)
	const at = path.findIndex((part) => ['p', 'reel', 'reels', 'tv'].includes(part))
	const code = path[at + 1]
	if (at < 0 || !code || !/^[A-Za-z0-9_-]+$/.test(code)) return null

	const kind = path[at] === 'p' ? 'p' : path[at] === 'tv' ? 'tv' : 'reel'
	const h = kind === 'p' ? 600 : 720
	return known('Instagram', `https://www.instagram.com/${kind}/${code}/embed/`, 400, h)
}

/**
 * Posts on X (Twitter), through `platform.twitter.com/embed/Tweet.html`, the frame X's widget script
 * builds. X's oEmbed only gives a blockquote plus a script, so this page is undocumented but frameable.
 */
function xPost(address: URL): Omit<WebEmbed, 'page'> | null {
	const path = segments(address)
	const id = path[path.indexOf('status') + 1]
	if (path.indexOf('status') < 0 || !id || !/^\d+$/.test(id)) return null
	return known('X', `https://platform.twitter.com/embed/Tweet.html?id=${id}`, 550, 600)
}

/** Excalidraw's shared scenes (`#json=…`) and live rooms (`#room=…`); the scene lives in the address's fragment. */
function excalidraw(address: URL): Omit<WebEmbed, 'page'> | null {
	if (address.pathname !== '/') return null
	return known('Excalidraw', `https://excalidraw.com/${address.hash}`, 800, 600)
}

/** Miro boards, as Miro's documented live embed (`/app/live-embed/<id>/`), loading straight away. */
function miro(address: URL): Omit<WebEmbed, 'page'> | null {
	const [app, view, id] = segments(address)
	if (app !== 'app' || (view !== 'board' && view !== 'live-embed') || !id || !/^[A-Za-z0-9_=-]+$/.test(id)) return null

	const src = new URL(`https://miro.com/app/live-embed/${id}/`)
	src.searchParams.set('autoplay', 'true')
	const widget = address.searchParams.get('moveToWidget')
	if (widget && /^\d+$/.test(widget)) src.searchParams.set('moveToWidget', widget)
	return known('Miro', src, 768, 432, 'fullscreen')
}

/**
 * The known services. Wikipedia isn't one: its pages (and its REST HTML) answer `frame-ancestors` with
 * Wikimedia's own domains only, so it shows as a plain site.
 */
const services: Service[] = [
	{ hosts: hostIs('youtube.com', 'music.youtube.com', 'youtu.be', 'youtube-nocookie.com'), frame: youTube },
	{ hosts: hostIs('vimeo.com', 'player.vimeo.com'), frame: vimeo },
	{ hosts: (host) => /^([a-z]{2}\.)?pinterest\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/.test(host), frame: pinterest },
	{ hosts: hostIs('open.spotify.com'), frame: spotify },
	{ hosts: hostIs('soundcloud.com'), frame: soundCloud },
	{ hosts: hostIs('loom.com'), frame: loom },
	{ hosts: hostIs('figma.com'), frame: figma },
	{ hosts: (host) => googleDomain.test(host.replace(/^maps\./, '')), frame: googleMaps },
	{ hosts: hostIs('docs.google.com'), frame: googleDocs },
	{ hosts: hostIs('drive.google.com'), frame: googleDrive },
	{ hosts: hostIs('codepen.io'), frame: codePen },
	{ hosts: hostIs('codesandbox.io'), frame: codeSandbox },
	{ hosts: hostIs('twitch.tv', 'clips.twitch.tv', 'player.twitch.tv'), frame: twitch },
	{ hosts: hostIs('dailymotion.com', 'dai.ly', 'geo.dailymotion.com'), frame: dailymotion },
	{ hosts: hostIs('tiktok.com'), frame: tikTok },
	{ hosts: hostIs('instagram.com'), frame: instagram },
	{ hosts: hostIs('x.com', 'twitter.com'), frame: xPost },
	{ hosts: hostIs('excalidraw.com'), frame: excalidraw },
	{ hosts: hostIs('miro.com'), frame: miro }
]
