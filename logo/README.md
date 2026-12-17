# Project Oxidian logo

<img src="svg/oxidian-bull.svg" alt="Project Oxidian logo" height="200" />

Every file here comes from the uidini document "Project Oxidian" (`FzZeNHC`), page **Logo**.
The bull is the layer **Oxidian Bull** inside the frame **Logo**. The platform frames below it hold
live references to that layer, so edit the bull once and export again.

| Folder / file | Frame it comes from | Use it for |
| --- | --- | --- |
| `drawing/original-drawing.png` | Original Drawing | The hand sketch the logo was built from |
| `svg/oxidian-bull.svg`, `png/bull/` | Oxidian Bull (cropped, transparent) | Anywhere the logo sits on its own: README, docs, about screens |
| `svg/oxidian-mark-square.svg`, `png/mark-square/` | Mark · square, transparent | Square slots: avatars, small icons, favicon |
| `svg/oxidian-app-icon.svg`, `png/app-icon/` | App icon · full bleed | iOS app icon, app stores, Apple touch icon (no transparency) |
| `svg/oxidian-app-icon-rounded.svg`, `png/app-icon-rounded/` (+ `.ico`) | App icon · rounded tile | Desktop app icon (Windows, macOS, Linux), PWA "any" icons |
| `svg/oxidian-android-foreground.svg`, `png/android/…-foreground-432.png` | Android · adaptive foreground | Android adaptive icon foreground (bull fits the 66 dp safe circle); background colour `#0d0d0d` |
| `svg/oxidian-android-monochrome.svg`, `png/android/…-monochrome-432.png` | the foreground, recoloured white | Android 13+ themed icon |
| `svg/oxidian-maskable.svg`, `png/maskable/` | Web · maskable | PWA maskable icons (bull inside the 80 % safe circle) |
| `png/social/oxidian-og-1200x630.png` | Social · Open Graph | Link previews (`og:image`, `twitter:image`) |
| `web/` | — | Drop-in files for oxidian.app: `favicon.ico` (16/32/48), `favicon.svg`, `apple-touch-icon.png`, `icon-192/512.png`, `icon-maskable-192/512.png`, `og-image.png`, `site.webmanifest` |

Brand background colour: `#0d0d0d`. The PNGs are rendered from the SVGs, which were checked against
Uidini's own canvas render. `svg/oxidian-og.svg` draws its text with the Lato font, so use the PNG
unless Lato is available.

Head tags for the site:

```html
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">
<meta name="theme-color" content="#0d0d0d">
<meta property="og:image" content="https://oxidian.app/og-image.png">
```
