/*
	──────────────────────────────
	   Notices for code ported into the bundle
	──────────────────────────────
	The licence notices of code ported into Oxidian's own source (not npm packages), written at the top of
	`main.js` by the build (`vite.config.ts` `banner`), as their licences ask: a release ships only
	`main.js`, and a notice kept only in a source file's header doesn't reach it (minifying drops comments).

	→ Bundled files count too: a font inlined into `main.js` ships under its own licence.
	→ NOTE: Node-safe on purpose: svelte-check loads `vite.config.ts`, and with it this file, under Node.
*/

/**
 * Tahoe Math's MIT notice: `variables/note-syntax/spoken-dates.ts` ports its `parseDate`, and
 * `questions.ts`, `percentages.ts` and `words.ts` its `ruleRewrite` patterns (Port Tahoe Math extras).
 */
const tahoeMath = `Tahoe Math (https://github.com/krishnanefx/obsidian-tahoe-math), parts ported into Oxidian's maths:

MIT License

Copyright (c) 2026 Krishnan Adaikkappan

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`

/**
 * The calendar's flag font (`features/calendar/views/assets/TwemojiCountryFlags.woff2`, inlined by
 * `flag-font.ts` for Windows): Twemoji's flag art under CC-BY 4.0, in the font from TalkJS's
 * country-flag-emoji-polyfill under MIT.
 */
const twemojiFlags = `Twemoji Country Flags (the font of https://github.com/talkjs/country-flag-emoji-polyfill), used by the calendar on Windows:

The emoji art comes from Twemoji (https://github.com/twitter/twemoji), Copyright 2020 Twitter, Inc and
other contributors, used and redistributed under CC-BY 4.0 (https://creativecommons.org/licenses/by/4.0/).

The font is from country-flag-emoji-polyfill, under the MIT License:

Copyright (c) 2022 TalkJS

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`

/** The notices as one comment for the top of `main.js`; no line of them can end the comment early. */
export const thirdPartyNotices = `/*!\n${[tahoeMath, twemojiFlags]
	.join('\n\n')
	.split('\n')
	.map((line) => ` * ${line}`.trimEnd())
	.join('\n')
	.replaceAll('*/', '* /')}\n */`
