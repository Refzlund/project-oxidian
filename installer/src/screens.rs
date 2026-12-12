/*
    ──────────────────────────────
             The screens
    ──────────────────────────────
    What each screen of the setup window holds, and where, in pixels at a given scale. No Windows call
    here: the window (window.rs) creates a real control for every label and button (so Tab, Enter and
    screen readers work) and paints every shape. Text is measured through `Measure`, which the window
    answers with the real fonts and tests answer with a fixed-width stand-in.

    → KEY: the server's address is on the first screen, in its own panel and the largest body font, never
      inside a sentence the server wrote: the person checks it before anything happens.
    → NOTE: sizes are in device-independent pixels (96 per inch) and multiplied by the scale (the monitor's
      DPI / 96), so the window is equally sharp at 100–200% scaling.
*/

use crate::paint::Rect;
use crate::ui::{shown, close_obsidian_why, CLOSE_OBSIDIAN, CLOSING_OBSIDIAN, OBSIDIAN_DID_NOT_CLOSE, Finished, Offer, SERVER_CAPTION, SETUP_WILL, Step, StepState, TRUST_ASK, TRUST_CHOICE, TRUST_WHY};

/** The window's client size at 100%; it only grows taller when a screen's text needs it. */
pub const WIDTH: f32 = 560.0;
pub const HEIGHT: f32 = 480.0;
/** Space between the window's edge and its content. */
const MARGIN: f32 = 32.0;
/** The button band at the bottom. */
const FOOTER: f32 = 68.0;
const BUTTON_HEIGHT: f32 = 36.0;
/** Space around a panel's content, and its corner radius. */
const PAD: f32 = 16.0;
/** The step marks' diameter, and the logo's size. */
const MARK: f32 = 22.0;
const LOGO: f32 = 48.0;

/** One state of the window. */
#[derive(Debug, Clone, PartialEq)]
pub enum Screen {
    /** The link is being checked with its server. */
    Checking { server: String },
    /** The file was renamed: the person is asked to copy their link. `again`: the clipboard held none. */
    AskLink { again: bool },
    /** The first question. */
    Welcome(Offer),
    /** The steps, ticking off. `cancelling`: Cancel was clicked and the running step is stopping. */
    Working { vault: String, steps: [StepState; 4], cancelling: bool },
    /** Obsidian must close first. `updating`: it must close to be updated (the screen says so). */
    CloseObsidian { closing: CloseState, updating: bool },
    Done(Finished),
    /** Why setup stopped, in the flow's own words. */
    Failed { message: String },
}

/** Where the close question is, after Close Obsidian. */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseState {
    /** Not chosen yet. */
    Asked,
    /** Chosen: Obsidian was asked to close and setup waits for it. */
    Closing,
    /** Chosen, and Obsidian is still open after the grace time. */
    DidNotClose,
}

/** What a button does. */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    SetUp,
    /** Pick another folder for the vault. */
    Change,
    /** The link is on the clipboard now. */
    Continue,
    /** Ask Obsidian to close, as its windows' close box would. */
    CloseObsidian,
    /** Open the vault in Obsidian, then close. */
    Open,
    Close,
    Cancel,
}

/** The window's fonts (Segoe UI), by role. */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Font {
    Small,
    Body,
    Strong,
    Heading,
    /** The server's address. */
    Address,
    Button,
}

impl Font {
    /** Every font, for creating them all at once. */
    pub const ALL: [Font; 6] = [Font::Small, Font::Body, Font::Strong, Font::Heading, Font::Address, Font::Button];

    /** @description The font's size in device-independent pixels. */
    pub fn size(self) -> f32 {
        match self {
            Font::Small => 12.0,
            Font::Body | Font::Strong | Font::Button => 14.0,
            Font::Address => 16.0,
            Font::Heading => 22.0,
        }
    }

    /** @description Whether it is semibold (else regular). */
    pub fn semibold(self) -> bool {
        matches!(self, Font::Strong | Font::Heading | Font::Address | Font::Button)
    }
}

/** A text colour, by meaning (the palette gives the colour). */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ink {
    Text,
    Muted,
    Accent,
    Danger,
}

/** What a control sits on, so its background matches (the palette gives the colour). */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Surface {
    Window,
    Card,
    Tint,
    Danger,
    Footer,
}

/** How a label fits its text. */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fit {
    /** Wraps onto as many lines as it needs (long words too). */
    Wrap,
    /** One line; a path too long for it loses its middle ("C:\…\Family"). */
    Path,
    /** One line; ends in "…" when too long. */
    End,
}

/** A piece of text: the window makes it a static control (an edit box when selectable). */
#[derive(Debug, Clone, PartialEq)]
pub struct Label {
    pub text: String,
    pub font: Font,
    pub ink: Ink,
    pub surface: Surface,
    pub rect: Rect,
    pub fit: Fit,
    /** Selectable and scrollable (an error's details, which a person may want to copy). */
    pub selectable: bool,
    /** Its text is taller than its box, so it scrolls (only a selectable one can). */
    pub scrolls: bool,
    /** Its text follows the running step's progress (the window updates it). */
    pub live: bool,
}

/** A button: the window makes it a real, owner-drawn button control. */
#[derive(Debug, Clone, PartialEq)]
pub struct Button {
    pub action: Action,
    pub label: String,
    /** Oxidian purple; the one Enter presses. */
    pub primary: bool,
    pub rect: Rect,
    pub surface: Surface,
}

/** A side stripe on a panel, saying what kind of note it is. */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stripe {
    Accent,
    Danger,
}

/** Something the window paints itself. */
#[derive(Debug, Clone, PartialEq)]
pub enum Shape {
    /** A rounded panel behind some labels. */
    Panel { rect: Rect, surface: Surface, stripe: Option<Stripe> },
    /** The button band, with a line on top. */
    Footer(Rect),
    /** Oxidian's icon. */
    Logo(Rect),
    /** A step's circle: empty, turning, or ticked. */
    Mark { rect: Rect, state: StepState },
    /** A progress bar: the running step's measure, or a moving stripe when it has none. */
    Bar(Rect),
}

/** A laid-out screen. Buttons are in Tab order. */
#[derive(Debug, Clone, PartialEq)]
pub struct View {
    pub labels: Vec<Label>,
    pub buttons: Vec<Button>,
    pub shapes: Vec<Shape>,
    /** What Enter does when no button has the focus, and where the focus starts. */
    pub primary: Option<Action>,
    /** What Esc and the window's close box do. */
    pub escape: Option<Action>,
    /** The client height this screen needs (at least `HEIGHT`). */
    pub height: i32,
}

/** What a click, a key or the close box leads to (window.rs carries it out). */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    Nothing,
    /** Send the action to the flow as the answer to the question on screen. */
    Answer,
    /** Open the folder picker (its folder then answers the question). */
    Pick,
    /** Ask the running step to stop; the window stays until the flow has stopped. */
    RequestCancel,
    /** Close the window at once: only while nothing has been written (the link is being checked). */
    Abandon,
}

/** @description The buttons (and close-box action) a screen offers. */
pub fn actions(screen: &Screen) -> &'static [Action] {
    match screen {
        Screen::Checking { .. } | Screen::Working { .. } => &[Action::Cancel],
        Screen::AskLink { .. } => &[Action::Continue, Action::Cancel],
        Screen::Welcome(_) => &[Action::Change, Action::SetUp, Action::Cancel],
        Screen::CloseObsidian { .. } => &[Action::CloseObsidian, Action::Cancel],
        Screen::Done(_) => &[Action::Open, Action::Close],
        Screen::Failed { .. } => &[Action::Close],
    }
}

/**
 * @description What `action` leads to on `screen`.
 * @param asked - a question is on screen (the flow waits for its answer)
 * @param answered - it was answered already (a second click must not answer the next question)
 * @param cancellable - the running step may be stopped now (`Progress::cancellable`)
 *
 * → KEY: on the steps screen Cancel only ever asks the flow to stop; the window never closes under a
 *   step, since one that can't be cut short (writing the vault, Obsidian's installer) may be running.
 */
pub fn decide(screen: &Screen, asked: bool, answered: bool, cancellable: bool, action: Action) -> Decision {
    if !actions(screen).contains(&action) {
        return Decision::Nothing;
    }
    match screen {
        Screen::Checking { .. } => Decision::Abandon,
        Screen::Working { cancelling, .. } => {
            if cancellable && !cancelling { Decision::RequestCancel } else { Decision::Nothing }
        }
        _ if !asked || answered => Decision::Nothing,
        Screen::Welcome(_) if action == Action::Change => Decision::Pick,
        _ => Decision::Answer,
    }
}

/**
 * @description The button that has the keyboard focus when a screen appears: its primary one, or none.
 *   A screen without one (the steps, the link check) focuses no button, so an Enter held down or pressed
 *   again from the screen before can't press its Cancel.
 */
pub fn initial_focus(view: &View) -> Option<Action> {
    view.primary
}

/** Measures text in pixels with the window's real fonts. */
pub trait Measure {
    /**
     * @description The size `text` takes in `font`.
     * @param wrap - the width to wrap at; None for one line
     */
    fn size(&self, text: &str, font: Font, wrap: Option<i32>) -> (i32, i32);
}

/** @description What a step is called, in the state it is in. */
pub fn step_label(step: Step, state: StepState) -> &'static str {
    match (step, state) {
        (Step::Link, _) => "Checking the link",
        (Step::Vault, _) => "Getting your vault",
        (Step::Obsidian, StepState::Waiting) => "Getting or updating Obsidian, if needed",
        (Step::Obsidian, StepState::Skipped) => "Obsidian is already installed",
        (Step::Obsidian, StepState::Updating | StepState::Updated) => "Updating Obsidian",
        (Step::Obsidian, _) => "Getting Obsidian",
        (Step::List, _) => "Adding it to Obsidian",
    }
}

/** Places elements top to bottom. */
struct Builder<'a> {
    measure: &'a dyn Measure,
    scale: f32,
    width: i32,
    view: View,
}

impl Builder<'_> {
    fn px(&self, dip: f32) -> i32 {
        (dip * self.scale).round() as i32
    }

    /// Adds a label at (x, y), `width` wide; returns its bottom edge.
    #[allow(clippy::too_many_arguments)]
    fn text(&mut self, text: &str, font: Font, ink: Ink, surface: Surface, x: i32, y: i32, width: i32, fit: Fit) -> i32 {
        let text = shown(text);
        let (_, height) = self.measure.size(&text, font, (fit == Fit::Wrap).then_some(width));
        let rect = Rect::at(x, y, width, height);
        self.view.labels.push(Label { text, font, ink, surface, rect, fit, selectable: false, scrolls: false, live: false });
        rect.bottom
    }

    /// A button `BUTTON_HEIGHT` tall, as wide as its label needs (at least `min` DIP).
    #[allow(clippy::too_many_arguments, reason = "the same placement arguments as `text`")]
    fn button(&mut self, action: Action, label: &str, primary: bool, x: i32, y: i32, min: f32, surface: Surface) -> Rect {
        let (text_width, _) = self.measure.size(label, Font::Button, None);
        let width = (text_width + self.px(40.0)).max(self.px(min));
        let rect = Rect::at(x, y, width, self.px(BUTTON_HEIGHT));
        self.view.buttons.push(Button { action, label: label.to_string(), primary, rect, surface });
        rect
    }

    /// The logo, the small "Oxidian setup" line and the heading; returns where the content starts.
    fn header(&mut self, heading: &str) -> i32 {
        let (margin, logo) = (self.px(MARGIN), self.px(LOGO));
        let top = self.px(28.0);
        self.view.shapes.push(Shape::Logo(Rect::at(margin, top, logo, logo)));
        let x = margin + logo + self.px(16.0);
        let width = self.width - x - margin;
        let below = self.text("Oxidian setup", Font::Small, Ink::Muted, Surface::Window, x, top + self.px(1.0), width, Fit::End);
        let below = self.text(heading, Font::Heading, Ink::Text, Surface::Window, x, below + self.px(1.0), width, Fit::Wrap);
        below.max(top + logo) + self.px(24.0)
    }

    /// A panel holding `content`, which adds labels inside (x, y, width) and returns its bottom edge.
    fn panel(&mut self, y: i32, surface: Surface, stripe: Option<Stripe>, content: impl FnOnce(&mut Self, i32, i32, i32) -> i32) -> i32 {
        let (margin, pad) = (self.px(MARGIN), self.px(PAD));
        let inner_x = margin + pad + if stripe.is_some() { self.px(4.0) } else { 0 };
        let bottom = content(self, inner_x, y + pad, self.width - margin - pad - inner_x) + pad;
        // Painted under the labels already placed: shapes are drawn before any control.
        self.view.shapes.push(Shape::Panel { rect: Rect { left: margin, top: y, right: self.width - margin, bottom }, surface, stripe });
        bottom
    }

    /// The server's address under its caption, inside a card.
    fn server_card(&mut self, y: i32, server: &str, warn: bool) -> i32 {
        self.panel(y, Surface::Card, None, |b, x, y, width| {
            let below = b.text(SERVER_CAPTION, Font::Small, Ink::Muted, Surface::Card, x, y, width, Fit::End);
            let below = b.text(server, Font::Address, Ink::Text, Surface::Card, x, below + b.px(4.0), width, Fit::Wrap);
            if !warn {
                return below;
            }
            b.text("Only go on if you know this address and expected an invitation from it.", Font::Small, Ink::Muted, Surface::Card, x, below + b.px(6.0), width, Fit::Wrap)
        })
    }

    /// The button band, its buttons right-aligned in the order given (the first is leftmost).
    fn footer(&mut self, content_bottom: i32, buttons: &[(Action, &str, bool)]) {
        let height = (content_bottom + self.px(24.0) + self.px(FOOTER)).max(self.px(HEIGHT));
        let top = height - self.px(FOOTER);
        self.view.shapes.push(Shape::Footer(Rect { left: 0, top, right: self.width, bottom: height }));
        self.view.height = height;

        let y = top + (self.px(FOOTER) - self.px(BUTTON_HEIGHT)) / 2;
        let widths: Vec<i32> = buttons
            .iter()
            .map(|(_, label, primary)| (self.measure.size(label, Font::Button, None).0 + self.px(40.0)).max(self.px(if *primary { 120.0 } else { 96.0 })))
            .collect();
        let gap = self.px(8.0);
        let mut x = self.width - self.px(MARGIN) - widths.iter().sum::<i32>() - gap * (buttons.len() as i32 - 1).max(0);
        for ((action, label, primary), width) in buttons.iter().zip(widths) {
            let min = width as f32 / self.scale;
            self.button(*action, label, *primary, x, y, min, Surface::Footer);
            x += width + gap;
        }
    }
}

/**
 * @description Lays out `screen` at `scale` (the monitor's DPI / 96).
 * @param measure - the window's fonts at that scale
 */
pub fn layout(screen: &Screen, scale: f32, measure: &dyn Measure) -> View {
    let mut b = Builder {
        measure,
        scale,
        width: (WIDTH * scale).round() as i32,
        view: View { labels: Vec::new(), buttons: Vec::new(), shapes: Vec::new(), primary: None, escape: None, height: 0 },
    };
    let (x, width) = (b.px(MARGIN), b.width - 2 * b.px(MARGIN));

    match screen {
        Screen::Checking { server } => {
            let y = b.header("Checking your join link");
            let y = b.text("Making sure the link still works, with the vault's server:", Font::Body, Ink::Text, Surface::Window, x, y, width, Fit::Wrap);
            let y = b.server_card(y + b.px(12.0), server, false);
            let bar = Rect::at(x, y + b.px(24.0), width, b.px(6.0));
            b.view.shapes.push(Shape::Bar(bar));
            b.footer(bar.bottom, &[(Action::Cancel, "Cancel", false)]);
            b.view.escape = Some(Action::Cancel);
        }
        Screen::AskLink { again } => {
            let y = b.header("Copy your join link");
            let y = b.text("This setup program doesn't know which vault to join, because its file was renamed.", Font::Body, Ink::Text, Surface::Window, x, y, width, Fit::Wrap);
            let mut y = b.text(
                "Copy the join link you were sent (it looks like https://\u{2026}/join/\u{2026}), then click Continue.",
                Font::Body,
                Ink::Text,
                Surface::Window,
                x,
                y + b.px(12.0),
                width,
                Fit::Wrap,
            );
            if *again {
                y = b.text("The clipboard doesn't hold a join link. Copy the whole link, then click Continue.", Font::Strong, Ink::Danger, Surface::Window, x, y + b.px(16.0), width, Fit::Wrap);
            }
            b.footer(y, &[(Action::Continue, "Continue", true), (Action::Cancel, "Cancel", false)]);
            (b.view.primary, b.view.escape) = (Some(Action::Continue), Some(Action::Cancel));
        }
        Screen::Welcome(offer) => {
            let y = b.header(&format!("Join \u{ab}{}\u{bb}", offer.vault));
            let y = b.text(&offer.who, Font::Body, Ink::Text, Surface::Window, x, y, width, Fit::Wrap);
            let y = b.server_card(y + b.px(16.0), &offer.server, true);

            let y = b.text("Where the vault goes", Font::Small, Ink::Muted, Surface::Window, x, y + b.px(20.0), width, Fit::End) + b.px(6.0);
            let change = b.button(Action::Change, "Change\u{2026}", false, 0, y, 96.0, Surface::Window);
            let field = Rect { left: x, top: y, right: b.width - b.px(MARGIN) - change.width() - b.px(8.0), bottom: change.bottom };
            // The button was measured first; move it to the field's right.
            let moved = Rect::at(field.right + b.px(8.0), y, change.width(), change.height());
            b.view.buttons.last_mut().expect("just added").rect = moved;
            b.view.shapes.push(Shape::Panel { rect: field, surface: Surface::Card, stripe: None });
            let line = b.measure.size("C:", Font::Body, None).1;
            let path_x = field.left + b.px(12.0);
            b.text(&offer.folder.display().to_string(), Font::Body, Ink::Text, Surface::Card, path_x, y + (field.height() - line) / 2, field.right - b.px(12.0) - path_x, Fit::Path);

            let y = b.text(
                SETUP_WILL,
                Font::Small,
                Ink::Muted,
                Surface::Window,
                x,
                field.bottom + b.px(16.0),
                width,
                Fit::Wrap,
            );
            b.footer(y, &[(Action::SetUp, "Set up", true), (Action::Cancel, "Cancel", false)]);
            (b.view.primary, b.view.escape) = (Some(Action::SetUp), Some(Action::Cancel));
        }
        Screen::Working { vault, steps, cancelling } => {
            let mut y = b.header(&format!("Setting up \u{ab}{vault}\u{bb}"));
            let (mark, gap) = (b.px(MARK), b.px(12.0));
            let label_x = x + mark + gap;
            for (step, state) in Step::ALL.into_iter().zip(*steps) {
                b.view.shapes.push(Shape::Mark { rect: Rect::at(x, y, mark, mark), state });
                let running = state.is_running();
                let (font, ink) = if running {
                    (Font::Strong, Ink::Text)
                } else if state.is_over() {
                    (Font::Body, Ink::Text)
                } else {
                    (Font::Body, Ink::Muted)
                };
                let line = b.measure.size("C:", font, None).1;
                let mut bottom = b.text(step_label(step, state), font, ink, Surface::Window, label_x, y + (mark - line) / 2, width - mark - gap, Fit::End).max(y + mark);
                if running {
                    let detail_y = bottom + b.px(4.0);
                    bottom = b.text(" ", Font::Small, Ink::Muted, Surface::Window, label_x, detail_y, width - mark - gap, Fit::End);
                    b.view.labels.last_mut().expect("just added").live = true;
                    let bar = Rect::at(label_x, bottom + b.px(8.0), width - mark - gap, b.px(6.0));
                    b.view.shapes.push(Shape::Bar(bar));
                    bottom = bar.bottom;
                }
                y = bottom + b.px(16.0);
            }
            let cancel = if *cancelling { "Cancelling\u{2026}" } else { "Cancel" };
            b.footer(y - b.px(16.0), &[(Action::Cancel, cancel, false)]);
            b.view.escape = Some(Action::Cancel);
        }
        Screen::CloseObsidian { closing, updating } => {
            let y = b.header("Close Obsidian to go on");
            let y = b.panel(y, Surface::Card, Some(Stripe::Accent), |b, x, y, width| {
                let below = b.text(CLOSE_OBSIDIAN, Font::Body, Ink::Text, Surface::Card, x, y, width, Fit::Wrap);
                b.text(close_obsidian_why(*updating), Font::Small, Ink::Muted, Surface::Card, x, below + b.px(8.0), width, Fit::Wrap)
            });
            let y = match closing {
                CloseState::Asked => y,
                CloseState::Closing => b.text(CLOSING_OBSIDIAN, Font::Body, Ink::Muted, Surface::Window, x, y + b.px(16.0), width, Fit::End),
                CloseState::DidNotClose => b.text(OBSIDIAN_DID_NOT_CLOSE, Font::Strong, Ink::Danger, Surface::Window, x, y + b.px(16.0), width, Fit::Wrap),
            };
            b.footer(y, &[(Action::CloseObsidian, "Close Obsidian", true), (Action::Cancel, "Cancel", false)]);
            (b.view.primary, b.view.escape) = (Some(Action::CloseObsidian), Some(Action::Cancel));
        }
        Screen::Done(finished) => {
            let y = b.header("Your vault is ready");
            let y = b.text(&finished.ready(), Font::Body, Ink::Text, Surface::Window, x, y, width, Fit::Wrap);
            let y = b.panel(y + b.px(8.0), Surface::Card, None, |b, x, y, width| b.text(&finished.folder.display().to_string(), Font::Strong, Ink::Text, Surface::Card, x, y - b.px(4.0), width, Fit::Path) - b.px(4.0));
            let mut y = y + b.px(16.0);
            for text in [finished.unlisted_text(), finished.obsidian_text()].into_iter().flatten() {
                y = b.panel(y, Surface::Danger, Some(Stripe::Danger), |b, x, y, width| {
                    b.text(&text, Font::Body, Ink::Text, Surface::Danger, x, y, width, Fit::Wrap)
                }) + b.px(12.0);
            }
            let y = b.panel(y, Surface::Tint, Some(Stripe::Accent), |b, x, y, width| {
                let below = b.text(TRUST_ASK, Font::Body, Ink::Text, Surface::Tint, x, y, width, Fit::Wrap);
                let below = b.text(TRUST_CHOICE, Font::Address, Ink::Accent, Surface::Tint, x, below + b.px(6.0), width, Fit::Wrap);
                b.text(TRUST_WHY, Font::Small, Ink::Muted, Surface::Tint, x, below + b.px(6.0), width, Fit::Wrap)
            });
            b.footer(y, &[(Action::Open, "Open Obsidian", true), (Action::Close, "Close", false)]);
            (b.view.primary, b.view.escape) = (Some(Action::Open), Some(Action::Close));
        }
        Screen::Failed { message } => {
            let y = b.header("Setup couldn't finish");
            let most = b.px(200.0);
            let y = b.panel(y, Surface::Danger, Some(Stripe::Danger), |b, x, y, width| {
                // It may name a folder or quote the system: made safe like every other label.
                let message = shown(message);
                let (_, height) = b.measure.size(&message, Font::Body, Some(width));
                let rect = Rect::at(x, y, width, height.min(most));
                b.view.labels.push(Label { text: message, font: Font::Body, ink: Ink::Text, surface: Surface::Danger, rect, fit: Fit::Wrap, selectable: true, scrolls: height > most, live: false });
                rect.bottom
            });
            b.footer(y, &[(Action::Close, "Close", true)]);
            (b.view.primary, b.view.escape) = (Some(Action::Close), Some(Action::Close));
        }
    }
    b.view
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// Every character 7 px wide and every line 18 px tall at 100%, wrapping at whole characters.
    struct Fixed(f32);

    impl Measure for Fixed {
        fn size(&self, text: &str, font: Font, wrap: Option<i32>) -> (i32, i32) {
            let (char_width, line) = ((font.size() / 2.0 * self.0).ceil() as i32, (font.size() * 1.35 * self.0).ceil() as i32);
            let width = text.chars().count() as i32 * char_width;
            match wrap {
                Some(wrap) => (width.min(wrap), line * (width.max(1) + wrap - 1) / wrap),
                None => (width, line),
            }
        }
    }

    fn offer(vault: &str, who: &str) -> Offer {
        Offer { server: "https://sync.example.com".into(), vault: vault.into(), who: who.into(), folder: PathBuf::from(r"C:\Users\Basia\Documents\Family"), plain: String::new() }
    }

    fn every_screen() -> Vec<Screen> {
        let long = "W".repeat(60);
        vec![
            Screen::Checking { server: "https://sync.example.com".into() },
            Screen::AskLink { again: true },
            Screen::Welcome(offer("Family", "Arthur invited you to the Obsidian vault \u{ab}Family\u{bb}.")),
            Screen::Welcome(offer(&long, &format!("{long} made this link to add this computer for {long} to the Obsidian vault \u{ab}{long}\u{bb}."))),
            Screen::Working { vault: "Family".into(), steps: [StepState::Done, StepState::Done, StepState::Running, StepState::Waiting], cancelling: false },
            Screen::CloseObsidian { closing: CloseState::DidNotClose, updating: false },
            Screen::Done(Finished { vault: "Family".into(), folder: PathBuf::from(r"C:\Docs\Family"), unlisted: Some("access denied".into()), old_obsidian: None }),
            Screen::Failed { message: "Couldn't download the vault. Check the internet connection.\n\nDetails: ".to_string() + &"x".repeat(2000) },
            // Updating an older Obsidian: its step, why it must close, and both warnings at once (the tallest finish).
            Screen::Working { vault: "Family".into(), steps: [StepState::Done, StepState::Done, StepState::Updating, StepState::Waiting], cancelling: false },
            Screen::CloseObsidian { closing: CloseState::Closing, updating: true },
            Screen::Done(Finished {
                vault: "Family".into(),
                folder: PathBuf::from(r"C:\Docs\Family"),
                unlisted: Some("access denied".into()),
                old_obsidian: Some(format!("Setup couldn't update this computer's Obsidian 1.7.6 to 1.15.1. Details: {}", "x".repeat(300))),
            }),
        ]
    }

    fn overlap(a: Rect, b: Rect) -> bool {
        a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
    }

    #[test]
    fn nothing_overlaps_and_everything_fits_at_every_scale() {
        for scale in [1.0, 1.25, 1.5, 2.0] {
            for screen in every_screen() {
                let view = layout(&screen, scale, &Fixed(scale));
                let width = (WIDTH * scale).round() as i32;
                assert!(view.height >= (HEIGHT * scale).round() as i32);
                // Controls are opaque rectangles: none may cover another, or a painted mark or bar.
                let mut solid: Vec<Rect> = view.labels.iter().map(|l| l.rect).chain(view.buttons.iter().map(|b| b.rect)).collect();
                solid.extend(view.shapes.iter().filter_map(|s| match s {
                    Shape::Mark { rect, .. } | Shape::Bar(rect) | Shape::Logo(rect) => Some(*rect),
                    _ => None,
                }));
                for (i, a) in solid.iter().enumerate() {
                    assert!(a.left >= 0 && a.right <= width && a.top >= 0 && a.bottom <= view.height, "{screen:?} at {scale}: {a:?} is outside");
                    for b in &solid[i + 1..] {
                        assert!(!overlap(*a, *b), "{screen:?} at {scale}: {a:?} overlaps {b:?}");
                    }
                }
            }
        }
    }

    #[test]
    fn the_welcome_shows_the_server_in_its_own_panel_above_the_folder_and_set_up_is_primary() {
        let view = layout(&every_screen()[2], 1.0, &Fixed(1.0));
        let server = view.labels.iter().find(|l| l.text == "https://sync.example.com").expect("the address is shown");
        assert_eq!((server.font, server.surface), (Font::Address, Surface::Card));
        let folder = view.labels.iter().find(|l| l.text.ends_with("Family") && l.fit == Fit::Path).expect("the folder is shown");
        assert!(server.rect.bottom < folder.rect.top);
        assert_eq!(view.primary, Some(Action::SetUp));
        assert_eq!(view.escape, Some(Action::Cancel));
        let actions: Vec<Action> = view.buttons.iter().map(|b| b.action).collect();
        assert_eq!(actions, [Action::Change, Action::SetUp, Action::Cancel], "Tab order: the folder's button, then Set up, then Cancel");
        assert!(view.buttons.iter().filter(|b| b.primary).map(|b| b.action).eq([Action::SetUp]));
    }

    #[test]
    fn only_a_screen_with_a_primary_button_starts_with_a_button_focused() {
        let focus: Vec<Option<Action>> = every_screen().iter().map(|screen| initial_focus(&layout(screen, 1.0, &Fixed(1.0)))).collect();
        assert_eq!(
            focus,
            [None, Some(Action::Continue), Some(Action::SetUp), Some(Action::SetUp), None, Some(Action::CloseObsidian), Some(Action::Open), Some(Action::Close), None, Some(Action::CloseObsidian), Some(Action::Open)],
            "the link check and the steps focus no button: Enter there must never reach Cancel"
        );
    }

    #[test]
    fn cancel_on_the_steps_never_closes_the_window_and_only_asks_while_allowed() {
        let working = |cancelling| Screen::Working { vault: "V".into(), steps: [StepState::Done, StepState::Running, StepState::Waiting, StepState::Waiting], cancelling };
        for asked in [false, true] {
            for answered in [false, true] {
                for cancellable in [false, true] {
                    for cancelling in [false, true] {
                        let decision = decide(&working(cancelling), asked, answered, cancellable, Action::Cancel);
                        let expected = if cancellable && !cancelling { Decision::RequestCancel } else { Decision::Nothing };
                        assert_eq!(decision, expected, "asked {asked}, answered {answered}, cancellable {cancellable}, cancelling {cancelling}");
                    }
                }
            }
        }
        assert_eq!(decide(&working(false), false, false, true, Action::Close), Decision::Nothing, "no other action does anything there");
    }

    #[test]
    fn a_question_is_answered_once_with_its_own_buttons_and_only_the_link_check_closes_at_once() {
        let screens = every_screen();
        assert_eq!(decide(&screens[0], false, false, false, Action::Cancel), Decision::Abandon);
        assert_eq!(decide(&screens[0], false, false, false, Action::SetUp), Decision::Nothing);
        assert_eq!(decide(&screens[2], true, false, false, Action::Change), Decision::Pick);
        assert_eq!(decide(&screens[2], true, false, false, Action::SetUp), Decision::Answer);
        assert_eq!(decide(&screens[6], true, false, false, Action::Close), Decision::Answer);
        assert_eq!(decide(&screens[6], true, false, false, Action::CloseObsidian), Decision::Nothing, "not a button of the finish screen");
        assert_eq!(decide(&screens[5], true, false, false, Action::CloseObsidian), Decision::Answer);
        for screen in &screens {
            for &action in actions(screen) {
                assert_ne!(decide(screen, true, true, true, action), Decision::Answer, "{screen:?}: answered already");
                assert_ne!(decide(screen, true, true, true, action), Decision::Pick);
                if !matches!(screen, Screen::Checking { .. }) {
                    assert_ne!(decide(screen, true, false, true, action), Decision::Abandon, "{screen:?}: only the link check may close at once");
                }
            }
        }
    }

    #[test]
    fn each_screen_offers_exactly_the_buttons_its_decisions_know() {
        for screen in every_screen() {
            let view = layout(&screen, 1.0, &Fixed(1.0));
            let buttons: Vec<Action> = view.buttons.iter().map(|b| b.action).collect();
            assert_eq!(buttons, actions(&screen), "{screen:?}: its buttons, in Tab order");
            for key in [view.primary, view.escape].into_iter().flatten() {
                assert!(actions(&screen).contains(&key), "{screen:?}: Enter/Esc does {key:?}, which is not a button");
            }
        }
    }

    /// A folder is named by the vault's name rule (join.rs, shared with the other apps), which keeps a
    /// bidirectional override and a C1 control; neither may reach the screen, nor through an error.
    #[test]
    fn a_hostile_folder_or_message_is_shown_without_its_control_characters() {
        let name = crate::join::vault_folder_name("\u{202E}evil\u{85}name");
        assert!(name.contains('\u{202E}') && name.contains('\u{85}'), "premise: the name rule keeps them ({name:?})");
        let folder = PathBuf::from(r"C:\Docs").join(&name);
        let mut offer = offer("Family", "Arthur invited you.");
        offer.folder = folder.clone();
        let screens = [
            Screen::Welcome(offer),
            Screen::Done(Finished { vault: "Family".into(), folder: folder.clone(), unlisted: Some(format!("couldn't write {}", folder.display())), old_obsidian: Some(format!("Couldn't save to {}.", folder.display())) }),
            Screen::Failed { message: format!("Couldn't create the folder {}.\n\nDetails: \u{2066}x\0", folder.display()) },
        ];
        for screen in &screens {
            let view = layout(screen, 1.0, &Fixed(1.0));
            for label in &view.labels {
                let bad = label.text.chars().find(|&c| (c.is_control() && c != '\n') || crate::ui::is_bidi_control(c));
                assert_eq!(bad, None, "{screen:?}: {:?}", label.text);
            }
        }
        let welcome = layout(&screens[0], 1.0, &Fixed(1.0));
        assert!(welcome.labels.iter().any(|l| l.fit == Fit::Path && l.text == "C:\\Docs\\\u{FFFD}evil\u{FFFD}name"), "shown, marked");
    }

    #[test]
    fn a_running_step_has_one_live_line_and_a_bar() {
        let view = layout(&every_screen()[4], 1.0, &Fixed(1.0));
        assert_eq!(view.labels.iter().filter(|l| l.live).count(), 1);
        assert_eq!(view.shapes.iter().filter(|s| matches!(s, Shape::Bar(_))).count(), 1);
        assert_eq!(view.shapes.iter().filter(|s| matches!(s, Shape::Mark { .. })).count(), 4);
        assert!(view.labels.iter().any(|l| l.text == "Getting Obsidian" && l.font == Font::Strong));
        assert!(view.labels.iter().any(|l| l.text == "Adding it to Obsidian" && l.ink == Ink::Muted));
        assert_eq!(view.primary, None, "Enter never cancels a running setup");
    }

    /// An update names itself (bold, with the live line and bar a running step has), and the close screen
    /// says Obsidian must close to be updated.
    #[test]
    fn an_update_is_shown_as_one() {
        let screens = every_screen();
        let working = layout(&screens[8], 1.0, &Fixed(1.0));
        assert!(working.labels.iter().any(|l| l.text == "Updating Obsidian" && l.font == Font::Strong));
        assert_eq!(working.labels.iter().filter(|l| l.live).count(), 1);
        assert_eq!(working.shapes.iter().filter(|s| matches!(s, Shape::Bar(_))).count(), 1);

        let close = layout(&screens[9], 1.0, &Fixed(1.0));
        assert!(close.labels.iter().any(|l| l.text == close_obsidian_why(true) && l.text.contains("update")));
        let plain_close = layout(&screens[5], 1.0, &Fixed(1.0));
        assert!(!plain_close.labels.iter().any(|l| l.text.contains("update")), "no update, no word of one");

        let done = layout(&screens[10], 1.0, &Fixed(1.0));
        assert!(done.labels.iter().any(|l| l.text.contains("Obsidian 1.7.6") && l.text.contains("obsidian.md") && l.surface == Surface::Danger));
        assert!(done.labels.iter().any(|l| l.text.contains("access denied")), "both warnings show");

        assert_eq!(step_label(Step::Obsidian, StepState::Updated), "Updating Obsidian", "the name stays when its tick comes");
        assert_eq!(step_label(Step::Obsidian, StepState::Done), "Getting Obsidian");
    }

    #[test]
    fn the_finish_names_the_trust_choice_and_a_long_error_scrolls_in_its_box() {
        let done = layout(&every_screen()[6], 1.0, &Fixed(1.0));
        assert!(done.labels.iter().any(|l| l.text == TRUST_CHOICE && l.ink == Ink::Accent));
        assert!(done.labels.iter().any(|l| l.text.contains("access denied")));
        assert_eq!(done.primary, Some(Action::Open));

        let failed = layout(&every_screen()[7], 1.0, &Fixed(1.0));
        let message = failed.labels.iter().find(|l| l.selectable).expect("the message can be selected");
        assert!(message.rect.height() <= 200 && message.scrolls, "capped; the box scrolls");
        let short = layout(&Screen::Failed { message: "Setup was stopped.".into() }, 1.0, &Fixed(1.0));
        assert!(!short.labels.iter().any(|l| l.scrolls), "a short message has no scroll bar");
        assert_eq!(failed.height, HEIGHT as i32);
    }
}
