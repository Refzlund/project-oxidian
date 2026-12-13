import { describe, expect, test } from 'bun:test'
import { isWebAddress, webEmbed } from './web-embed'

/** The frame address a web address gets, or null. */
const src = (url: string) => webEmbed(url)?.src ?? null

describe('which text is a web address', () => {
	test('http and https addresses with a real host, also bare www. and inside <…>', () => {
		expect(isWebAddress('https://example.com')).toBe(true)
		expect(isWebAddress('http://example.com/a?b=c#d')).toBe(true)
		expect(isWebAddress('  https://example.com/page  ')).toBe(true)
		expect(isWebAddress('<https://example.com/page>')).toBe(true)
		expect(isWebAddress('HTTPS://EXAMPLE.COM')).toBe(true)
		expect(isWebAddress('www.example.com/page')).toBe(true)
		expect(isWebAddress('http://localhost:5173/')).toBe(true)
	})

	test('notes, words, other text and dot-less hosts are not', () => {
		expect(isWebAddress('[[Note]]')).toBe(false)
		expect(isWebAddress('hello')).toBe(false)
		expect(isWebAddress('plan.md')).toBe(false)
		expect(isWebAddress('example.com')).toBe(false)
		expect(isWebAddress('')).toBe(false)
		expect(isWebAddress('https://intranet/')).toBe(false)
		expect(isWebAddress('https://example..com/')).toBe(false)
		expect(isWebAddress('see https://example.com')).toBe(false)
		expect(isWebAddress('https://example.com and more')).toBe(false)
	})

	// Security: a frame only ever loads http(s); every other scheme is refused before it is parsed.
	test('only http(s): script, file, data and other schemes are never addresses', () => {
		for (const text of [
			'javascript:alert(1)',
			'JavaScript:alert(1)//https://example.com',
			' javascript:alert(1) ',
			'<javascript:alert(1)>',
			'file:///C:/Users/secret.txt',
			'data:text/html,<script>alert(1)</script>',
			'vbscript:msgbox(1)',
			'ftp://example.com/file',
			'app://obsidian.md/index.html',
			'obsidian://open?vault=x',
			'//example.com/page'
		]) {
			expect(isWebAddress(text)).toBe(false)
			expect(webEmbed(text)).toBeNull()
		}
	})

	test('an address carrying a user name or password is refused (a phishing shape)', () => {
		expect(webEmbed('https://youtube.com@evil.example/watch?v=dQw4w9WgXcQ')).toBeNull()
		expect(webEmbed('https://user:pass@example.com/')).toBeNull()
	})
})

describe('every embed is an https frame on the service it names', () => {
	test('known services always load over https, even from an http address', () => {
		expect(src('http://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('https://releases.obsidian.md/youtube?v=dQw4w9WgXcQ')
		expect(src('http://vimeo.com/76979871')).toBe('https://player.vimeo.com/video/76979871')
	})
})

describe('YouTube', () => {
	// (Through Obsidian's own YouTube page: YouTube won't play in a frame on Obsidian's `app://` page.)
	const embed = 'https://releases.obsidian.md/youtube?v=dQw4w9WgXcQ'

	test('every common shape of a video address', () => {
		expect(src('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(embed)
		expect(src('https://youtube.com/watch?v=dQw4w9WgXcQ&feature=share&si=abc')).toBe(embed)
		expect(src('https://m.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(embed)
		expect(src('https://music.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(embed)
		expect(src('https://WWW.YOUTUBE.COM/watch?v=dQw4w9WgXcQ')).toBe(embed)
		expect(src('https://youtu.be/dQw4w9WgXcQ')).toBe(embed)
		expect(src('https://youtu.be/dQw4w9WgXcQ?si=tracking')).toBe(embed)
		expect(src('https://www.youtube.com/live/dQw4w9WgXcQ')).toBe(embed)
		expect(src('https://www.youtube.com/embed/dQw4w9WgXcQ')).toBe(embed)
		expect(src('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ')).toBe(embed)
		expect(src('<https://youtu.be/dQw4w9WgXcQ>')).toBe(embed)
	})

	test('a video frame is 16:9 with the permissions YouTube asks for', () => {
		const frame = webEmbed('https://youtu.be/dQw4w9WgXcQ')
		expect(frame).toMatchObject({ provider: 'YouTube', known: true, size: { w: 640, h: 360 } })
		expect(frame?.allow).toContain('autoplay')
		expect(frame?.allow).toContain('encrypted-media')
		expect(frame?.allow).toContain('fullscreen')
	})

	test('shorts are tall', () => {
		const frame = webEmbed('https://www.youtube.com/shorts/dQw4w9WgXcQ')
		expect(frame?.src).toBe(embed)
		expect(frame?.size).toEqual({ w: 315, h: 560 })
	})

	test('playlists, alone or with a video', () => {
		expect(src('https://www.youtube.com/playlist?list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf')).toBe(
			'https://releases.obsidian.md/youtube?v=videoseries&list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf'
		)
		expect(src('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf&index=2')).toBe(
			`${embed}&list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf`
		)
		// A playlist page without a list is just a page.
		expect(webEmbed('https://www.youtube.com/playlist')?.known).toBe(false)
	})

	test('start times in every form become start= seconds', () => {
		expect(src('https://youtu.be/dQw4w9WgXcQ?t=90')).toBe(`${embed}&start=90`)
		expect(src('https://youtu.be/dQw4w9WgXcQ?t=90s')).toBe(`${embed}&start=90`)
		expect(src('https://youtu.be/dQw4w9WgXcQ?t=1m30s')).toBe(`${embed}&start=90`)
		expect(src('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1h2m3s')).toBe(`${embed}&start=3723`)
		expect(src('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=2m')).toBe(`${embed}&start=120`)
		expect(src('https://www.youtube.com/embed/dQw4w9WgXcQ?start=45')).toBe(`${embed}&start=45`)
		expect(src('https://www.youtube.com/watch?v=dQw4w9WgXcQ#t=1m30s')).toBe(`${embed}&start=90`)
		// Zero or nonsense is no start time.
		expect(src('https://youtu.be/dQw4w9WgXcQ?t=0')).toBe(embed)
		expect(src('https://youtu.be/dQw4w9WgXcQ?t=soon')).toBe(embed)
		expect(src('https://youtu.be/dQw4w9WgXcQ?t=1m30s&x=1')).toBe(`${embed}&start=90`)
	})

	// Security: an id that isn't YouTube's 11-character shape never reaches the embed address.
	test('a crafted id is rejected and the address shows as a plain page', () => {
		for (const url of [
			'https://www.youtube.com/watch?v=dQw4w9WgX"c',
			'https://www.youtube.com/watch?v=dQw4w9W%22gX',
			'https://www.youtube.com/watch?v=../../evil',
			'https://www.youtube.com/watch?v=dQw4w9WgXc/',
			'https://www.youtube.com/watch?v=dQw4w9WgXc%3F',
			'https://youtu.be/dQw4w9WgXcQ%2F..%2Fx',
			'https://youtu.be/dQw4w9WgX"c',
			'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL"><script>'
		]) {
			const frame = webEmbed(url)
			expect(frame?.known).toBe(false)
			expect(frame?.src).not.toContain('releases.obsidian.md')
			expect(frame?.src).not.toContain('"')
		}
	})
})

describe('Vimeo', () => {
	test('public, unlisted (hash → h=), channel and player addresses', () => {
		expect(src('https://vimeo.com/76979871')).toBe('https://player.vimeo.com/video/76979871')
		expect(src('https://vimeo.com/76979871?share=copy')).toBe('https://player.vimeo.com/video/76979871')
		expect(src('https://vimeo.com/123456/abcd1234ef')).toBe('https://player.vimeo.com/video/123456?h=abcd1234ef')
		expect(src('https://vimeo.com/channels/staffpicks/76979871')).toBe('https://player.vimeo.com/video/76979871')
		expect(src('https://player.vimeo.com/video/123456?h=abcd1234ef')).toBe('https://player.vimeo.com/video/123456?h=abcd1234ef')
		expect(src('https://vimeo.com/76979871#t=1m30s')).toBe('https://player.vimeo.com/video/76979871#t=90s')
		expect(webEmbed('https://vimeo.com/76979871')).toMatchObject({ provider: 'Vimeo', size: { w: 640, h: 360 } })
	})

	test('a crafted hash is rejected', () => {
		expect(webEmbed('https://player.vimeo.com/video/123?h=abc%22%3E')?.known).toBe(false)
		expect(webEmbed('https://vimeo.com/about')?.known).toBe(false)
	})
})

describe('Pinterest', () => {
	const pin = 'https://assets.pinterest.com/ext/embed.html?id=99360735500167749'

	test('pins on every country domain become the pin widget, tall', () => {
		expect(src('https://www.pinterest.com/pin/99360735500167749/')).toBe(pin)
		expect(src('https://pinterest.com/pin/99360735500167749')).toBe(pin)
		expect(src('https://www.pinterest.co.uk/pin/99360735500167749/')).toBe(pin)
		expect(src('https://pinterest.de/pin/99360735500167749/')).toBe(pin)
		expect(src('https://www.pinterest.com.au/pin/99360735500167749/')).toBe(pin)
		expect(src('https://de.pinterest.com/pin/99360735500167749/?utm_source=x')).toBe(pin)
		expect(src('https://www.pinterest.com/pin/cozy-reading-nook--99360735500167749/')).toBe(pin)
		const frame = webEmbed('https://www.pinterest.com/pin/99360735500167749/')
		expect(frame?.provider).toBe('Pinterest')
		expect(frame!.size.h).toBeGreaterThan(frame!.size.w)
	})

	test('boards, crafted ids and pin.it short links are plain sites', () => {
		expect(webEmbed('https://www.pinterest.com/someone/recipes/')?.known).toBe(false)
		expect(webEmbed('https://www.pinterest.com/pin/123abc"/')?.known).toBe(false)
		// A pin.it link only names its pin after a network redirect, which this module never makes.
		expect(webEmbed('https://pin.it/3xYzAbC')).toMatchObject({ known: false, provider: 'pin.it', src: 'https://pin.it/3xYzAbC' })
	})
})

describe('Spotify', () => {
	test('every kind of page, locale prefixes and share tracking dropped', () => {
		const id = '4uLU6hMCjMI75M1A2tKUQC'
		for (const kind of ['track', 'album', 'playlist', 'episode', 'show', 'artist']) {
			expect(src(`https://open.spotify.com/${kind}/${id}`)).toBe(`https://open.spotify.com/embed/${kind}/${id}`)
		}
		expect(src(`https://open.spotify.com/intl-de/track/${id}?si=abc`)).toBe(`https://open.spotify.com/embed/track/${id}`)
		expect(src(`https://open.spotify.com/embed/album/${id}`)).toBe(`https://open.spotify.com/embed/album/${id}`)
		expect(webEmbed(`https://open.spotify.com/track/${id}`)?.size).toEqual({ w: 400, h: 152 })
		expect(webEmbed(`https://open.spotify.com/playlist/${id}`)?.size).toEqual({ w: 400, h: 352 })
	})

	test('unknown kinds and wrong-length ids are plain sites', () => {
		expect(webEmbed('https://open.spotify.com/user/someone')?.known).toBe(false)
		expect(webEmbed('https://open.spotify.com/track/short')?.known).toBe(false)
	})
})

describe('SoundCloud', () => {
	test('tracks, private tracks and sets go to the widget with the canonical address encoded', () => {
		expect(src('https://soundcloud.com/forss/flickermood')).toBe(
			'https://w.soundcloud.com/player/?url=https%3A%2F%2Fsoundcloud.com%2Fforss%2Fflickermood'
		)
		expect(src('https://m.soundcloud.com/forss/flickermood?utm_source=clipboard&si=1')).toBe(
			'https://w.soundcloud.com/player/?url=https%3A%2F%2Fsoundcloud.com%2Fforss%2Fflickermood'
		)
		expect(src('https://soundcloud.com/forss/flickermood/s-AbC123')).toBe(
			'https://w.soundcloud.com/player/?url=https%3A%2F%2Fsoundcloud.com%2Fforss%2Fflickermood%2Fs-AbC123'
		)
		expect(src('https://soundcloud.com/forss/sets/soulhack')).toBe(
			'https://w.soundcloud.com/player/?url=https%3A%2F%2Fsoundcloud.com%2Fforss%2Fsets%2Fsoulhack'
		)
		expect(webEmbed('https://soundcloud.com/forss/flickermood')?.size).toEqual({ w: 640, h: 166 })
	})

	test("SoundCloud's own pages and a user alone are plain sites", () => {
		expect(webEmbed('https://soundcloud.com/discover/sets')?.known).toBe(false)
		expect(webEmbed('https://soundcloud.com/forss')?.known).toBe(false)
	})
})

describe('Loom', () => {
	test('share links, with or without title words, become embeds', () => {
		const id = '0281766fa2d04bb788eaf19e65135184'
		expect(src(`https://www.loom.com/share/${id}`)).toBe(`https://www.loom.com/embed/${id}`)
		expect(src(`https://www.loom.com/share/${id}?sid=abc`)).toBe(`https://www.loom.com/embed/${id}`)
		expect(src(`https://loom.com/share/Weekly-update-${id}`)).toBe(`https://www.loom.com/embed/${id}`)
		expect(webEmbed('https://www.loom.com/share/not-a-video')?.known).toBe(false)
	})
})

describe('Figma', () => {
	test('files of every kind go to embed.figma.com, keeping the frame they point at', () => {
		expect(src('https://www.figma.com/design/BAZsTPbh6W1r66Bdo/My-File?node-id=0-3&t=abc')).toBe(
			'https://embed.figma.com/design/BAZsTPbh6W1r66Bdo?embed-host=oxidian&node-id=0-3'
		)
		expect(src('https://www.figma.com/file/BAZsTPbh6W1r66Bdo/Old-link')).toBe('https://embed.figma.com/design/BAZsTPbh6W1r66Bdo?embed-host=oxidian')
		expect(src('https://www.figma.com/proto/BAZsTPbh6W1r66Bdo/Flow')).toBe('https://embed.figma.com/proto/BAZsTPbh6W1r66Bdo?embed-host=oxidian')
		expect(src('https://www.figma.com/board/BAZsTPbh6W1r66Bdo/Jam')).toBe('https://embed.figma.com/board/BAZsTPbh6W1r66Bdo?embed-host=oxidian')
		expect(src('https://www.figma.com/slides/BAZsTPbh6W1r66Bdo/Deck')).toBe('https://embed.figma.com/slides/BAZsTPbh6W1r66Bdo?embed-host=oxidian')
	})

	test('community pages, branches and crafted node ids', () => {
		expect(webEmbed('https://www.figma.com/community/file/123')?.known).toBe(false)
		expect(webEmbed('https://www.figma.com/design/BAZsTPbh6W1r66Bdo/branch/XYZ/File')?.known).toBe(false)
		expect(src('https://www.figma.com/design/BAZsTPbh6W1r66Bdo/F?node-id=1-2%22%3E')).toBe(
			'https://embed.figma.com/design/BAZsTPbh6W1r66Bdo?embed-host=oxidian'
		)
	})
})

describe('Google Maps', () => {
	test('searches, places and centred views use the key-less output=embed form', () => {
		expect(src('https://maps.google.com/maps?q=Copenhagen')).toBe('https://www.google.com/maps?q=Copenhagen&output=embed')
		expect(src('https://www.google.com/maps?q=Tivoli+Gardens')).toBe('https://www.google.com/maps?q=Tivoli+Gardens&output=embed')
		expect(src('https://www.google.com/maps/place/Tivoli+Gardens/@55.6737,12.5681,17z/data=!3m1')).toBe(
			'https://www.google.com/maps?q=Tivoli+Gardens&ll=55.6737%2C12.5681&z=17&output=embed'
		)
		expect(src('https://www.google.com/maps/search/coffee/@55.67,12.56,14.5z')).toBe(
			'https://www.google.com/maps?q=coffee&ll=55.67%2C12.56&z=15&output=embed'
		)
		expect(src('https://www.google.com/maps/@55.67,12.56,12z')).toBe('https://www.google.com/maps?ll=55.67%2C12.56&z=12&output=embed')
		expect(src('https://www.google.co.uk/maps/@51.5,-0.12,10z')).toBe('https://www.google.com/maps?ll=51.5%2C-0.12&z=10&output=embed')
	})

	test('an embed address is kept; directions, short links and other Google pages are plain sites', () => {
		expect(src('https://www.google.com/maps/embed?pb=!1m2!2m1!1sCopenhagen')).toBe('https://www.google.com/maps/embed?pb=%211m2%212m1%211sCopenhagen')
		expect(webEmbed('https://www.google.com/maps/dir/A/B')?.known).toBe(false)
		expect(webEmbed('https://maps.app.goo.gl/AbCdEf')?.known).toBe(false)
		expect(webEmbed('https://www.google.com/search?q=maps')?.known).toBe(false)
	})
})

describe('Google Docs, Sheets, Slides, Forms and Drive', () => {
	test('shared files show through /preview, published ones through their embed', () => {
		expect(src('https://docs.google.com/document/d/1AbC_d-E/edit?usp=sharing')).toBe('https://docs.google.com/document/d/1AbC_d-E/preview')
		expect(src('https://docs.google.com/document/u/1/d/1AbC_d-E/edit')).toBe('https://docs.google.com/document/d/1AbC_d-E/preview')
		expect(src('https://docs.google.com/spreadsheets/d/1AbC/edit#gid=0')).toBe('https://docs.google.com/spreadsheets/d/1AbC/preview')
		expect(src('https://docs.google.com/presentation/d/1AbC/edit#slide=id.p')).toBe('https://docs.google.com/presentation/d/1AbC/preview')
		expect(src('https://docs.google.com/document/d/e/2PACX-1vAbC/pub')).toBe('https://docs.google.com/document/d/e/2PACX-1vAbC/pub?embedded=true')
		expect(src('https://docs.google.com/spreadsheets/d/e/2PACX-1vAbC/pubhtml')).toBe(
			'https://docs.google.com/spreadsheets/d/e/2PACX-1vAbC/pubhtml?widget=true&headers=false'
		)
		expect(src('https://docs.google.com/presentation/d/e/2PACX-1vAbC/pub?start=false')).toBe('https://docs.google.com/presentation/d/e/2PACX-1vAbC/embed')
		expect(src('https://docs.google.com/forms/d/e/1FAIpQLSAbC/viewform')).toBe('https://docs.google.com/forms/d/e/1FAIpQLSAbC/viewform?embedded=true')
		expect(webEmbed('https://docs.google.com/spreadsheets/d/1AbC/edit')?.provider).toBe('Google Sheets')
	})

	test('Drive files show through Drive preview', () => {
		expect(src('https://drive.google.com/file/d/1AbC_d-E/view?usp=sharing')).toBe('https://drive.google.com/file/d/1AbC_d-E/preview')
		expect(src('https://drive.google.com/open?id=1AbC_d-E')).toBe('https://drive.google.com/file/d/1AbC_d-E/preview')
	})

	test("a form's editor and crafted ids are plain sites", () => {
		expect(webEmbed('https://docs.google.com/forms/d/1AbC/edit')?.known).toBe(false)
		expect(webEmbed('https://drive.google.com/open?id=1AbC"/x')?.known).toBe(false)
	})
})

describe('CodePen and CodeSandbox', () => {
	test('pens become result-first embeds', () => {
		const pen = 'https://codepen.io/chriscoyier/embed/gfdDu?default-tab=result'
		expect(src('https://codepen.io/chriscoyier/pen/gfdDu')).toBe(pen)
		expect(src('https://codepen.io/chriscoyier/full/gfdDu')).toBe(pen)
		expect(src('https://codepen.io/chriscoyier/details/gfdDu')).toBe(pen)
		expect(webEmbed('https://codepen.io/chriscoyier')?.known).toBe(false)
	})

	test('sandboxes become /embed/', () => {
		expect(src('https://codesandbox.io/s/react-new-abc123')).toBe('https://codesandbox.io/embed/react-new-abc123')
		expect(src('https://codesandbox.io/p/sandbox/bun-elysia-rdxljp?file=/src/index.ts')).toBe('https://codesandbox.io/embed/bun-elysia-rdxljp')
		expect(webEmbed('https://codesandbox.io/dashboard')?.known).toBe(false)
	})
})

describe('Twitch', () => {
	// The player only allows `https://<parent>`; Obsidian's origin is `app://obsidian.md`, so it always refuses.
	test('is named but shown as a plain site, for opening in the browser', () => {
		expect(webEmbed('https://www.twitch.tv/somechannel')).toMatchObject({
			src: 'https://www.twitch.tv/somechannel',
			provider: 'Twitch',
			known: false
		})
		expect(webEmbed('https://clips.twitch.tv/SomeClipSlug')?.provider).toBe('Twitch')
	})
})

describe('Dailymotion', () => {
	test('video pages, short links and embeds become the geo player', () => {
		const player = 'https://geo.dailymotion.com/player.html?video=x8abc12'
		expect(src('https://www.dailymotion.com/video/x8abc12')).toBe(player)
		expect(src('https://www.dailymotion.com/video/x8abc12_some-title')).toBe(player)
		expect(src('https://dai.ly/x8abc12')).toBe(player)
		expect(src('https://www.dailymotion.com/embed/video/x8abc12')).toBe(player)
		expect(webEmbed('https://www.dailymotion.com/x8abc12')?.known).toBe(false)
	})
})

describe('TikTok', () => {
	test('videos become the player/v1 frame its oEmbed gives, tall', () => {
		const player = 'https://www.tiktok.com/player/v1/6718335390845095173'
		expect(src('https://www.tiktok.com/@scout2015/video/6718335390845095173?is_from_webapp=1')).toBe(player)
		expect(src('https://www.tiktok.com/embed/v2/6718335390845095173')).toBe(player)
		expect(webEmbed('https://www.tiktok.com/@scout2015/video/6718335390845095173')?.size).toEqual({ w: 325, h: 578 })
		expect(webEmbed('https://vm.tiktok.com/ZMabc123/')?.known).toBe(false)
		expect(webEmbed('https://www.tiktok.com/@scout2015')?.known).toBe(false)
	})
})

describe('Instagram', () => {
	test('posts and reels become their /embed/ page', () => {
		expect(src('https://www.instagram.com/p/BsOGulcndj-/')).toBe('https://www.instagram.com/p/BsOGulcndj-/embed/')
		expect(src('https://www.instagram.com/p/BsOGulcndj-/?igsh=abc')).toBe('https://www.instagram.com/p/BsOGulcndj-/embed/')
		expect(src('https://www.instagram.com/someone/p/BsOGulcndj-/')).toBe('https://www.instagram.com/p/BsOGulcndj-/embed/')
		expect(src('https://www.instagram.com/reel/C0abcdefghi/')).toBe('https://www.instagram.com/reel/C0abcdefghi/embed/')
		expect(src('https://www.instagram.com/reels/C0abcdefghi/')).toBe('https://www.instagram.com/reel/C0abcdefghi/embed/')
		expect(webEmbed('https://www.instagram.com/someone/')?.known).toBe(false)
	})
})

describe('X (Twitter)', () => {
	test('posts on x.com and twitter.com become the tweet frame', () => {
		const tweet = 'https://platform.twitter.com/embed/Tweet.html?id=20'
		expect(src('https://x.com/jack/status/20')).toBe(tweet)
		expect(src('https://twitter.com/jack/status/20?s=20')).toBe(tweet)
		expect(src('https://mobile.twitter.com/jack/status/20')).toBe(tweet)
		expect(webEmbed('https://x.com/jack')?.known).toBe(false)
		expect(webEmbed('https://x.com/jack/status/20abc')?.known).toBe(false)
	})
})

describe('Excalidraw and Miro', () => {
	test('Excalidraw scenes keep their fragment', () => {
		expect(src('https://excalidraw.com/#json=AbC123,KeY_456')).toBe('https://excalidraw.com/#json=AbC123,KeY_456')
		expect(src('https://excalidraw.com/#room=abc,def')).toBe('https://excalidraw.com/#room=abc,def')
		expect(webEmbed('https://excalidraw.com/#json=a,b')?.provider).toBe('Excalidraw')
	})

	test('Miro boards become live embeds', () => {
		expect(src('https://miro.com/app/board/uXjVOabc12=/')).toBe('https://miro.com/app/live-embed/uXjVOabc12=/?autoplay=true')
		expect(src('https://miro.com/app/board/uXjVOabc12=/?moveToWidget=3458764521234567890&share_link_id=1')).toBe(
			'https://miro.com/app/live-embed/uXjVOabc12=/?autoplay=true&moveToWidget=3458764521234567890'
		)
		expect(webEmbed('https://miro.com/pricing/')?.known).toBe(false)
	})
})

describe('plain sites', () => {
	test('any other address is framed as it is, 640×480, and may refuse', () => {
		expect(webEmbed('https://example.com/article?id=3')).toEqual({
			src: 'https://example.com/article?id=3',
			page: 'https://example.com/article?id=3',
			provider: 'example.com',
			size: { w: 640, h: 480 },
			known: false,
			allow: ''
		})
		expect(webEmbed('http://localhost:5173/')?.src).toBe('http://localhost:5173/')
		expect(webEmbed('www.example.com')?.src).toBe('https://www.example.com/')
	})

	test('Wikipedia only allows its own sites to frame it, so it is a plain site', () => {
		expect(webEmbed('https://en.wikipedia.org/wiki/Cat')).toMatchObject({ known: false, provider: 'en.wikipedia.org' })
	})

	test('tracking parameters are dropped from the page', () => {
		expect(webEmbed('https://example.com/a?utm_source=x&utm_medium=y&id=3&fbclid=z')?.src).toBe('https://example.com/a?id=3')
	})

	test('a known service keeps the pasted page for opening in the browser', () => {
		expect(webEmbed('https://youtu.be/dQw4w9WgXcQ?t=90&utm_source=x')?.page).toBe('https://youtu.be/dQw4w9WgXcQ?t=90')
	})
})
