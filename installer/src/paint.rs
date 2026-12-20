/*
    ──────────────────────────────
         Shapes and colours
    ──────────────────────────────
    The setup window's look, with no Windows call in it: the two palettes (light and dark, plus the
    person's own high-contrast colours) and a small pixel buffer that draws smooth rounded rectangles,
    rings and strokes, and a few of Lucide's icons (the ones the plugin's Sharing view shows). The window
    paints its panels, buttons, step marks, progress bar and folder tree here, then copies the buffer to the
    screen in one go.

    → NOTE: GDI's own RoundRect/Ellipse draw jagged edges at 100% scaling; each shape here is a signed
      distance field (negative inside), and a pixel's cover is how much of it lies inside, so every edge is
      anti-aliased at any scale without GDI+ or a GPU.
*/

/** A colour as 0xRRGGBB. */
pub type Rgb = u32;

/** The setup window's colours for one theme. */
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Palette {
    /** The window's background. */
    pub window: Rgb,
    /** Body text. */
    pub text: Rgb,
    /** Secondary text: labels, hints. */
    pub muted: Rgb,
    /** A raised panel (the server's address, the vault folder). */
    pub card: Rgb,
    /** A panel's edge. */
    pub card_edge: Rgb,
    /** The button band at the bottom. */
    pub footer: Rgb,
    /** The line above the button band. */
    pub footer_edge: Rgb,
    /** Oxidian purple: the primary button, done marks, the progress bar. */
    pub accent: Rgb,
    /** The primary button under the mouse. */
    pub accent_hover: Rgb,
    /** The primary button while pressed. */
    pub accent_pressed: Rgb,
    /** Text on the accent colour. */
    pub on_accent: Rgb,
    /** Accent-coloured words, readable on the window and on a tinted panel. */
    pub accent_text: Rgb,
    /** A secondary button. */
    pub button: Rgb,
    /** A secondary button under the mouse. */
    pub button_hover: Rgb,
    /** A secondary button while pressed. */
    pub button_pressed: Rgb,
    /** A secondary button's edge. */
    pub button_edge: Rgb,
    /** A disabled button's fill and text. */
    pub disabled: Rgb,
    pub disabled_text: Rgb,
    /** A panel tinted with the accent (the "what to choose in Obsidian" note). */
    pub tint: Rgb,
    /** A panel tinted for an error, and the colour of an error's mark and words. */
    pub danger_tint: Rgb,
    pub danger: Rgb,
    /** An empty progress track and a step not reached yet. */
    pub track: Rgb,
    /** The keyboard focus ring. */
    pub focus: Rgb,
    /** The faintest text still readable: a folder this device doesn't keep, a row's mode icon (Obsidian's `--text-faint`). */
    pub faint: Rgb,
    /** A tree row or menu item under the mouse. */
    pub row_hover: Rgb,
    /** The selected tree row, and the words on it. */
    pub row_selected: Rgb,
    pub row_selected_text: Rgb,
    /** The person's high-contrast colours: a hover is shown by an edge, a selection in their highlight colours. */
    pub high_contrast: bool,
}

impl Palette {
    /** @description Windows' light look, with Oxidian's purple (#7c3aed, the join page's button). */
    pub fn light() -> Palette {
        Palette {
            window: 0xFFFFFF,
            text: 0x1B1B1F,
            muted: 0x5F5F66,
            card: 0xF6F5F8,
            card_edge: 0xE3E1E8,
            footer: 0xF3F3F5,
            footer_edge: 0xE5E5E8,
            accent: 0x7C3AED,
            accent_hover: 0x6D28D9,
            accent_pressed: 0x5B21B6,
            on_accent: 0xFFFFFF,
            accent_text: 0x6D28D9,
            button: 0xFFFFFF,
            button_hover: 0xF4F4F6,
            button_pressed: 0xEAEAEE,
            button_edge: 0xCFCFD6,
            disabled: 0xE6E6EA,
            disabled_text: 0x9A9AA2,
            tint: 0xF3EDFF,
            danger_tint: 0xFDECEE,
            danger: 0xC42B1C,
            track: 0xDCDAE2,
            focus: 0x1B1B1F,
            faint: 0x86868F,
            row_hover: 0xEBEAEF,
            row_selected: 0xE6DCFB,
            row_selected_text: 0x1B1B1F,
            high_contrast: false,
        }
    }

    /** @description Windows' dark look, with the same purple (white on #7c3aed keeps a 5.7:1 contrast). */
    pub fn dark() -> Palette {
        Palette {
            window: 0x202023,
            text: 0xF5F5F7,
            muted: 0xB4B4BC,
            card: 0x2B2B30,
            card_edge: 0x3A3A41,
            footer: 0x1A1A1D,
            footer_edge: 0x2E2E33,
            accent: 0x7C3AED,
            accent_hover: 0x8B5CF6,
            accent_pressed: 0x6D28D9,
            on_accent: 0xFFFFFF,
            accent_text: 0xC4B5FD,
            button: 0x2E2E34,
            button_hover: 0x38383F,
            button_pressed: 0x2A2A2F,
            button_edge: 0x46464E,
            disabled: 0x34343A,
            disabled_text: 0x7A7A82,
            tint: 0x2D2540,
            danger_tint: 0x3E2427,
            danger: 0xFF99A4,
            track: 0x45454D,
            focus: 0xF5F5F7,
            faint: 0x8E8E97,
            row_hover: 0x35353B,
            row_selected: 0x3B3252,
            row_selected_text: 0xF5F5F7,
            high_contrast: false,
        }
    }

    /**
     * @description The person's high-contrast colours, so the window keeps their theme's meaning: panels
     *   blend into the window and are told apart by edges, and selection colours stand in for the accent.
     * @param window,text,muted,highlight,on_highlight - Windows' COLOR_WINDOW, COLOR_WINDOWTEXT,
     *   COLOR_GRAYTEXT, COLOR_HIGHLIGHT and COLOR_HIGHLIGHTTEXT
     */
    pub fn high_contrast(window: Rgb, text: Rgb, muted: Rgb, highlight: Rgb, on_highlight: Rgb) -> Palette {
        Palette {
            window,
            text,
            muted: text,
            card: window,
            card_edge: text,
            footer: window,
            footer_edge: text,
            accent: highlight,
            accent_hover: highlight,
            accent_pressed: highlight,
            on_accent: on_highlight,
            accent_text: text,
            button: window,
            button_hover: window,
            button_pressed: window,
            button_edge: text,
            disabled: window,
            disabled_text: muted,
            tint: window,
            danger_tint: window,
            danger: text,
            track: muted,
            focus: text,
            faint: muted,
            row_hover: window,
            row_selected: highlight,
            row_selected_text: on_highlight,
            high_contrast: true,
        }
    }
}

/**
 * A Lucide icon (lucide.dev, ISC licence, © Lucide Contributors): the ones the plugin's Sharing view shows,
 * redrawn from their 24 × 24 outlines so the setup window looks like Obsidian.
 */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Icon {
    ChevronRight,
    ChevronDown,
    Folder,
    FolderOpen,
    /** A file in the folder tree. */
    File,
    /** "Keep on this device". */
    HardDrive,
    /** "On demand on this device". */
    Cloud,
    /** "Don't keep on this device". */
    CloudOff,
    /** The chosen item of a menu. */
    Check,
}

/** Builds an icon's strokes in its 24-unit box: straight runs, circular arcs and rounded corners, as points. */
struct Outline {
    lines: Vec<Vec<(f32, f32)>>,
}

impl Outline {
    fn new() -> Outline {
        Outline { lines: Vec::new() }
    }

    /** Starts a new stroke at `point`. */
    fn start(&mut self, point: (f32, f32)) -> &mut Self {
        self.lines.push(vec![point]);
        self
    }

    fn to(&mut self, point: (f32, f32)) -> &mut Self {
        self.lines.last_mut().expect("a stroke was started").push(point);
        self
    }

    /** An arc of the circle at (cx, cy), from angle `from` to `to` in degrees (y down, so growing is clockwise). */
    fn arc(&mut self, (cx, cy): (f32, f32), radius: f32, from: f32, to: f32) -> &mut Self {
        let steps = ((to - from).abs() / 12.0).ceil().max(1.0) as usize;
        for step in 0..=steps {
            let angle = (from + (to - from) * step as f32 / steps as f32).to_radians();
            self.to((cx + radius * angle.cos(), cy + radius * angle.sin()));
        }
        self
    }

    /** A curve to `end` bent towards `corner` (a rounded corner that isn't a right angle). */
    fn bend(&mut self, corner: (f32, f32), end: (f32, f32)) -> &mut Self {
        let start = *self.lines.last().and_then(|line| line.last()).expect("a stroke was started");
        for step in 1..=6 {
            let t = step as f32 / 6.0;
            let along = |a: f32, b: f32, c: f32| (1.0 - t) * (1.0 - t) * a + 2.0 * (1.0 - t) * t * b + t * t * c;
            self.to((along(start.0, corner.0, end.0), along(start.1, corner.1, end.1)));
        }
        self
    }
}

impl Icon {
    /** @description Its strokes, as Lucide draws them in a 24 × 24 box. */
    fn outline(self) -> Vec<Vec<(f32, f32)>> {
        let mut o = Outline::new();
        match self {
            Icon::ChevronRight => {
                o.start((9.0, 18.0)).to((15.0, 12.0)).to((9.0, 6.0));
            }
            Icon::ChevronDown => {
                o.start((6.0, 9.0)).to((12.0, 15.0)).to((18.0, 9.0));
            }
            Icon::Check => {
                o.start((20.0, 6.0)).to((9.0, 17.0)).to((4.0, 12.0));
            }
            Icon::Folder => {
                // M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z
                o.start((20.0, 20.0)).arc((20.0, 18.0), 2.0, 90.0, 0.0).to((22.0, 8.0)).arc((20.0, 8.0), 2.0, 0.0, -90.0).to((12.1, 6.0));
                o.arc((12.1, 4.0), 2.0, 90.0, 146.9).to((9.6, 3.9)).arc((7.93, 5.0), 2.0, -33.4, -90.0).to((4.0, 3.0));
                o.arc((4.0, 5.0), 2.0, -90.0, -180.0).to((2.0, 18.0)).arc((4.0, 18.0), 2.0, 180.0, 90.0).to((20.0, 20.0));
            }
            Icon::FolderOpen => {
                // m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2
                o.start((6.0, 14.0)).to((7.5, 11.1)).bend((8.07, 10.0), (9.24, 10.0)).to((20.0, 10.0)).arc((20.0, 12.0), 2.0, -90.0, 14.5);
                o.to((20.4, 18.5)).bend((20.02, 20.0), (18.45, 20.0)).to((4.0, 20.0)).arc((4.0, 18.0), 2.0, 90.0, 180.0).to((2.0, 5.0));
                o.arc((4.0, 5.0), 2.0, 180.0, 270.0).to((7.9, 3.0)).arc((7.9, 5.0), 2.0, -90.0, -33.4).to((10.4, 5.1));
                o.arc((12.07, 4.0), 2.0, 146.6, 90.0).to((18.0, 6.0)).arc((18.0, 8.0), 2.0, -90.0, 0.0).to((20.0, 10.0));
            }
            Icon::File => {
                // M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z; M14 2v4a2 2 0 0 0 2 2h4 (Lucide's `file`)
                o.start((15.0, 2.0)).to((6.0, 2.0)).arc((6.0, 4.0), 2.0, -90.0, -180.0).to((4.0, 20.0)).arc((6.0, 20.0), 2.0, 180.0, 90.0).to((18.0, 22.0));
                o.arc((18.0, 20.0), 2.0, 90.0, 0.0).to((20.0, 7.0)).to((15.0, 2.0));
                o.start((14.0, 2.0)).to((14.0, 6.0)).arc((16.0, 6.0), 2.0, 180.0, 90.0).to((20.0, 8.0));
            }
            Icon::HardDrive => {
                // line 22,12 → 2,12; M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z; two dots at y 16
                o.start((22.0, 12.0)).to((2.0, 12.0));
                o.start((5.45, 5.11)).to((2.0, 12.0)).to((2.0, 18.0)).arc((4.0, 18.0), 2.0, 180.0, 90.0).to((20.0, 20.0)).arc((20.0, 18.0), 2.0, 90.0, 0.0);
                o.to((22.0, 12.0)).to((18.55, 5.11)).bend((17.99, 4.0), (16.76, 4.0)).to((7.24, 4.0)).bend((6.01, 4.0), (5.45, 5.11));
                o.start((6.0, 16.0));
                o.start((10.0, 16.0));
            }
            Icon::Cloud => {
                // M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z
                o.start((17.5, 19.0)).to((9.0, 19.0)).arc((9.0, 12.0), 7.0, 90.0, 343.4).to((17.5, 10.0)).arc((17.5, 14.5), 4.5, -90.0, 90.0);
            }
            Icon::CloudOff => {
                // m2 2 20 20; M5.782 5.782A7 7 0 0 0 9 19h8.5a4.5 4.5 0 0 0 1.307-.193; M21.532 16.5A4.5 4.5 0 0 0 17.5 10h-1.79A7.008 7.008 0 0 0 10 5.07
                o.start((2.0, 2.0)).to((22.0, 22.0));
                o.start((5.782, 5.782)).arc((9.0, 12.0), 7.0, 242.6, 90.0).to((17.5, 19.0)).arc((17.5, 14.5), 4.5, 90.0, 73.1);
                o.start((21.532, 16.5)).arc((17.5, 14.5), 4.5, 26.4, -90.0).to((15.71, 10.0)).arc((9.0, 12.0), 7.0, -16.6, -81.8);
            }
        }
        o.lines
    }
}

/** A rectangle in pixels: left, top, right, bottom (right and bottom excluded). */
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    /** @description A rectangle from its corner and size. */
    pub fn at(x: i32, y: i32, width: i32, height: i32) -> Rect {
        Rect { left: x, top: y, right: x + width, bottom: y + height }
    }

    pub fn width(&self) -> i32 {
        self.right - self.left
    }

    pub fn height(&self) -> i32 {
        self.bottom - self.top
    }

    /** @description The rectangle shrunk by `by` on every side (grown when negative). */
    pub fn inset(&self, by: i32) -> Rect {
        Rect { left: self.left + by, top: self.top + by, right: self.right - by, bottom: self.bottom - by }
    }
}

/** A pixel buffer (0x00RRGGBB, top row first) that shapes are drawn into. */
pub struct Canvas {
    pub width: i32,
    pub height: i32,
    pub pixels: Vec<u32>,
}

/** How much of a pixel a shape covers, from the shape's signed distance at the pixel's centre. */
fn cover(distance: f32) -> f32 {
    (0.5 - distance).clamp(0.0, 1.0)
}

/** @description `over` laid on `under` with `alpha` (0–1) of it showing. */
pub fn blend(under: Rgb, over: Rgb, alpha: f32) -> Rgb {
    let channel = |shift: u32| {
        let (a, b) = (((under >> shift) & 0xFF) as f32, ((over >> shift) & 0xFF) as f32);
        ((a + (b - a) * alpha).round() as u32) << shift
    };
    channel(16) | channel(8) | channel(0)
}

impl Canvas {
    /** @description A canvas filled with `background`. */
    pub fn new(width: i32, height: i32, background: Rgb) -> Canvas {
        let (width, height) = (width.max(1), height.max(1));
        Canvas { width, height, pixels: vec![background; (width * height) as usize] }
    }

    /** @description The colour at (x, y); panics outside the canvas. */
    #[cfg(test)]
    pub fn at(&self, x: i32, y: i32) -> Rgb {
        self.pixels[(y * self.width + x) as usize]
    }

    /** @description Fills a pixel-aligned rectangle (no edge to smooth). */
    pub fn fill(&mut self, rect: Rect, color: Rgb) {
        let (x0, x1) = (rect.left.max(0), rect.right.min(self.width));
        for y in rect.top.max(0)..rect.bottom.min(self.height) {
            let row = (y * self.width) as usize;
            self.pixels[row + x0 as usize..row + x1.max(x0) as usize].fill(color);
        }
    }

    /**
     * @description Paints `color` wherever `distance` (a signed distance, negative inside) says the shape
     *   is, inside `bounds` only.
     */
    fn shade(&mut self, bounds: (f32, f32, f32, f32), color: Rgb, distance: impl Fn(f32, f32) -> f32) {
        let pixels = Rect { left: bounds.0.floor() as i32 - 1, top: bounds.1.floor() as i32 - 1, right: bounds.2.ceil() as i32 + 1, bottom: bounds.3.ceil() as i32 + 1 };
        self.shade_within(pixels, color, distance);
    }

    /// `shade`, touching only the pixels inside `within`.
    fn shade_within(&mut self, within: Rect, color: Rgb, distance: impl Fn(f32, f32) -> f32) {
        let (x0, y0) = (within.left.max(0), within.top.max(0));
        let (x1, y1) = (within.right.min(self.width), within.bottom.min(self.height));
        for y in y0..y1 {
            for x in x0..x1 {
                let alpha = cover(distance(x as f32 + 0.5, y as f32 + 0.5));
                if alpha > 0.0 {
                    let pixel = &mut self.pixels[(y * self.width + x) as usize];
                    *pixel = if alpha >= 1.0 { color } else { blend(*pixel, color, alpha) };
                }
            }
        }
    }

    /** @description A filled rectangle with rounded corners of `radius` pixels. */
    pub fn round_rect(&mut self, rect: Rect, radius: f32, color: Rgb) {
        let (left, top, right, bottom) = (rect.left as f32, rect.top as f32, rect.right as f32, rect.bottom as f32);
        self.shade((left, top, right, bottom), color, |x, y| round_rect_distance(x, y, left, top, right, bottom, radius));
    }

    /**
     * @description The part of a filled rounded rectangle that lies inside `within` (e.g. a panel's
     *   coloured left edge: the panel's own shape, cut off straight).
     */
    pub fn round_rect_within(&mut self, rect: Rect, radius: f32, color: Rgb, within: Rect) {
        let (left, top, right, bottom) = (rect.left as f32, rect.top as f32, rect.right as f32, rect.bottom as f32);
        self.shade_within(within, color, |x, y| round_rect_distance(x, y, left, top, right, bottom, radius));
    }

    /** @description The outline of a rounded rectangle: a band `width` pixels wide just inside its edge. */
    pub fn round_rect_edge(&mut self, rect: Rect, radius: f32, width: f32, color: Rgb) {
        let (left, top, right, bottom) = (rect.left as f32, rect.top as f32, rect.right as f32, rect.bottom as f32);
        self.shade((left, top, right, bottom), color, |x, y| {
            let d = round_rect_distance(x, y, left, top, right, bottom, radius);
            (d + width / 2.0).abs() - width / 2.0
        });
    }

    /** @description A filled circle. */
    pub fn disc(&mut self, cx: f32, cy: f32, radius: f32, color: Rgb) {
        self.shade((cx - radius, cy - radius, cx + radius, cy + radius), color, |x, y| (x - cx).hypot(y - cy) - radius);
    }

    /** @description A circle's outline, `width` pixels wide, centred on `radius`. */
    pub fn ring(&mut self, cx: f32, cy: f32, radius: f32, width: f32, color: Rgb) {
        let reach = radius + width;
        self.shade((cx - reach, cy - reach, cx + reach, cy + reach), color, |x, y| ((x - cx).hypot(y - cy) - radius).abs() - width / 2.0);
    }

    /**
     * @description Part of a ring with round ends: from `start` turning clockwise by `sweep` (radians,
     *   0 = pointing right, as the screen's y grows downward).
     */
    #[allow(clippy::too_many_arguments, reason = "a circle, a stroke, an angle range and a colour: grouping them would only rename them")]
    pub fn arc(&mut self, cx: f32, cy: f32, radius: f32, width: f32, start: f32, sweep: f32, color: Rgb) {
        let reach = radius + width;
        let (end_x, end_y) = (cx + radius * (start + sweep).cos(), cy + radius * (start + sweep).sin());
        let (start_x, start_y) = (cx + radius * start.cos(), cy + radius * start.sin());
        self.shade((cx - reach, cy - reach, cx + reach, cy + reach), color, |x, y| {
            let angle = (y - cy).atan2(x - cx);
            let along = (angle - start).rem_euclid(std::f32::consts::TAU);
            if along <= sweep {
                ((x - cx).hypot(y - cy) - radius).abs() - width / 2.0
            } else {
                (x - start_x).hypot(y - start_y).min((x - end_x).hypot(y - end_y)) - width / 2.0
            }
        });
    }

    /** @description A straight stroke with round ends from (ax, ay) to (bx, by). */
    pub fn line(&mut self, (ax, ay): (f32, f32), (bx, by): (f32, f32), width: f32, color: Rgb) {
        let reach = width;
        let bounds = (ax.min(bx) - reach, ay.min(by) - reach, ax.max(bx) + reach, ay.max(by) + reach);
        self.shade(bounds, color, |x, y| segment_distance(x, y, ax, ay, bx, by) - width / 2.0);
    }

    /**
     * @description Strokes with round ends and joins along each of `lines` (each a run of points; one point is a
     *   dot), all in one pass, so where they meet is no darker than anywhere else.
     */
    pub fn strokes(&mut self, lines: &[Vec<(f32, f32)>], width: f32, color: Rgb) {
        let points = lines.iter().flatten();
        let (mut x0, mut y0, mut x1, mut y1) = (f32::MAX, f32::MAX, f32::MIN, f32::MIN);
        for &(x, y) in points {
            (x0, y0, x1, y1) = (x0.min(x), y0.min(y), x1.max(x), y1.max(y));
        }
        if x0 > x1 {
            return;
        }
        self.shade((x0 - width, y0 - width, x1 + width, y1 + width), color, |x, y| {
            let mut nearest = f32::MAX;
            for line in lines {
                let pairs = line.windows(2).map(|pair| (pair[0], pair[1]));
                let single = (line.len() == 1).then(|| (line[0], line[0]));
                for (a, b) in pairs.chain(single) {
                    nearest = nearest.min(segment_distance(x, y, a.0, a.1, b.0, b.1));
                }
            }
            nearest - width / 2.0
        });
    }

    /**
     * @description Draws `icon` in the `size`-pixel square at (x, y), its stroke Lucide's 2 units of 24, scaled.
     */
    pub fn icon(&mut self, icon: Icon, x: f32, y: f32, size: f32, color: Rgb) {
        let unit = size / 24.0;
        let lines: Vec<Vec<(f32, f32)>> = icon.outline().into_iter().map(|line| line.into_iter().map(|(px, py)| (x + px * unit, y + py * unit)).collect()).collect();
        self.strokes(&lines, 2.0 * unit, color);
    }
}

/// Signed distance from (x, y) to a rounded rectangle (negative inside).
fn round_rect_distance(x: f32, y: f32, left: f32, top: f32, right: f32, bottom: f32, radius: f32) -> f32 {
    let (half_w, half_h) = ((right - left) / 2.0, (bottom - top) / 2.0);
    let radius = radius.min(half_w).min(half_h).max(0.0);
    let qx = (x - (left + half_w)).abs() - (half_w - radius);
    let qy = (y - (top + half_h)).abs() - (half_h - radius);
    qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0) - radius
}

/// Distance from (x, y) to the segment from a to b.
fn segment_distance(x: f32, y: f32, ax: f32, ay: f32, bx: f32, by: f32) -> f32 {
    let (dx, dy) = (bx - ax, by - ay);
    let length = dx * dx + dy * dy;
    let t = if length == 0.0 { 0.0 } else { (((x - ax) * dx + (y - ay) * dy) / length).clamp(0.0, 1.0) };
    (x - (ax + t * dx)).hypot(y - (ay + t * dy))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colours_blend_by_channel() {
        assert_eq!(blend(0x000000, 0xFFFFFF, 0.0), 0x000000);
        assert_eq!(blend(0x000000, 0xFFFFFF, 1.0), 0xFFFFFF);
        assert_eq!(blend(0x000000, 0xFF8000, 0.5), 0x804000);
    }

    #[test]
    fn a_rounded_rectangle_is_solid_inside_empty_outside_and_smooth_at_its_corners() {
        let mut canvas = Canvas::new(40, 40, 0xFFFFFF);
        canvas.round_rect(Rect::at(10, 10, 20, 20), 6.0, 0x000000);
        assert_eq!(canvas.at(20, 20), 0x000000, "the middle");
        assert_eq!(canvas.at(10, 20), 0x000000, "an edge pixel on a straight side");
        assert_eq!(canvas.at(9, 20), 0xFFFFFF, "just outside");
        assert_eq!(canvas.at(10, 10), 0xFFFFFF, "the cut-off corner");
        let corner = canvas.at(11, 11);
        assert!(corner != 0x000000 && corner != 0xFFFFFF, "the curve is anti-aliased: {corner:06x}");
    }

    #[test]
    fn an_edge_is_drawn_inside_the_shape_and_leaves_its_middle() {
        let mut canvas = Canvas::new(40, 40, 0xFFFFFF);
        canvas.round_rect_edge(Rect::at(10, 10, 20, 20), 4.0, 1.0, 0x000000);
        assert_eq!(canvas.at(20, 10), 0x000000);
        assert_eq!(canvas.at(20, 20), 0xFFFFFF);
        assert_eq!(canvas.at(20, 9), 0xFFFFFF);
    }

    #[test]
    fn rings_arcs_and_lines_cover_where_they_should() {
        let mut canvas = Canvas::new(40, 40, 0xFFFFFF);
        canvas.ring(20.0, 20.0, 10.0, 2.0, 0x000000);
        assert_eq!(canvas.at(20, 20), 0xFFFFFF, "a ring's middle stays empty");
        assert_eq!(canvas.at(29, 19), 0x000000, "on the ring");

        let mut canvas = Canvas::new(40, 40, 0xFFFFFF);
        // A quarter from 12 o'clock to 3 o'clock.
        canvas.arc(20.0, 20.0, 10.0, 2.0, -std::f32::consts::FRAC_PI_2, std::f32::consts::FRAC_PI_2, 0x000000);
        assert_eq!(canvas.at(26, 12), 0x000000, "inside the quarter");
        assert_eq!(canvas.at(12, 27), 0xFFFFFF, "the opposite quarter is empty");

        let mut canvas = Canvas::new(40, 40, 0xFFFFFF);
        canvas.line((5.0, 20.5), (35.0, 20.5), 3.0, 0x000000);
        assert_eq!(canvas.at(20, 20), 0x000000);
        assert_eq!(canvas.at(20, 25), 0xFFFFFF);
    }

    #[test]
    fn fills_are_clipped_to_the_canvas() {
        let mut canvas = Canvas::new(4, 4, 0);
        canvas.fill(Rect { left: -5, top: 2, right: 9, bottom: 9 }, 0x123456);
        assert_eq!(canvas.at(0, 1), 0);
        assert_eq!(canvas.at(3, 3), 0x123456);
        canvas.round_rect(Rect::at(-10, -10, 100, 100), 3.0, 0xFF);
        assert_eq!(canvas.at(0, 0), 0xFF);

        let mut canvas = Canvas::new(40, 40, 0xFFFFFF);
        canvas.round_rect_within(Rect::at(10, 10, 20, 20), 6.0, 0x000000, Rect::at(10, 0, 4, 40));
        assert_eq!(canvas.at(12, 20), 0x000000, "inside the cut");
        assert_eq!(canvas.at(14, 20), 0xFFFFFF, "the rest of the shape is untouched");
        assert_eq!(canvas.at(10, 10), 0xFFFFFF, "and the cut keeps the shape's rounded corner");
    }

    #[test]
    fn each_icon_draws_inside_its_box_and_a_dot_is_a_dot() {
        for icon in [Icon::ChevronRight, Icon::ChevronDown, Icon::Folder, Icon::FolderOpen, Icon::File, Icon::HardDrive, Icon::Cloud, Icon::CloudOff, Icon::Check] {
            let mut canvas = Canvas::new(40, 40, 0xFFFFFF);
            canvas.icon(icon, 8.0, 8.0, 24.0, 0x000000);
            let inked: Vec<(i32, i32)> = (0..40).flat_map(|y| (0..40).map(move |x| (x, y))).filter(|&(x, y)| canvas.at(x, y) != 0xFFFFFF).collect();
            assert!(inked.len() > 20, "{icon:?} draws something");
            assert!(inked.iter().all(|&(x, y)| (7..34).contains(&x) && (7..34).contains(&y)), "{icon:?} stays in its box");
            // Every point of the outline lies within Lucide's 24-unit box.
            assert!(icon.outline().iter().flatten().all(|&(x, y)| (0.0..=24.0).contains(&x) && (0.0..=24.0).contains(&y)), "{icon:?}");
        }
        let mut canvas = Canvas::new(40, 40, 0xFFFFFF);
        canvas.icon(Icon::Folder, 8.0, 8.0, 24.0, 0x000000);
        assert_eq!(canvas.at(20, 20), 0xFFFFFF, "an outline, not a fill");
        assert_eq!(canvas.at(20, 27), 0x000000, "its bottom edge (y 20 of 24)");
        let mut dot = Canvas::new(10, 10, 0xFFFFFF);
        dot.strokes(&[vec![(5.0, 5.0)]], 4.0, 0x000000);
        assert_eq!((dot.at(5, 5), dot.at(0, 0)), (0x000000, 0xFFFFFF));
    }
}
