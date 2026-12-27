/*
    ──────────────────────────────
             The screens
    ──────────────────────────────
    What each screen of the setup window holds, and where, in pixels at a given scale. No Windows call
    here: the window (window.rs) creates a real control for every label, button and input (so Tab, Enter
    and screen readers work) and paints every shape. Text is measured through `Measure`, which the window
    answers with the real fonts and tests answer with a fixed-width stand-in.

    → KEY: the server's address is on the first screen, in its own panel and the largest body font, never
      inside a sentence the server wrote: the person checks it before anything happens.
    → NOTE: sizes are in device-independent pixels (96 per inch) and multiplied by the scale (the monitor's
      DPI / 96), so the window is equally sharp at 100–200% scaling.
*/

use crate::folder_tree::{FolderTree, Node};
use crate::join_choices::{NAME_MAX, QUIET_DAY_CHOICES, clean_name, quiet_label};
use crate::paint::Rect;
use crate::ui::{
    CLOSE_OBSIDIAN, CLOSING_OBSIDIAN, Finished, OBSIDIAN_DID_NOT_CLOSE, OUTDATED, Offer, SERVER_CAPTION, SETUP_WILL, Step, StepState, TRUST_ASK, TRUST_BOX, TRUST_CHOICE, TRUST_NOTE,
    close_obsidian_why, shown,
};

/** The window's client size at 100%; it only grows taller when a screen's text needs it. */
pub const WIDTH: f32 = 560.0;
pub const HEIGHT: f32 = 480.0;
/** Space between the window's edge and its content. */
const MARGIN: f32 = 32.0;
/** The button band at the bottom. */
const FOOTER: f32 = 68.0;
const BUTTON_HEIGHT: f32 = 36.0;
/** A text box's and a drop-down list's height. */
const INPUT_HEIGHT: f32 = 34.0;
/** A folder tree row's height, as in the plugin's Sharing view. */
pub const TREE_ROW: f32 = 30.0;
/**
 * The most rows the folder tree shows at once; more scroll inside it. Eight keep the folder question (with the
 * quiet period) inside a 1080p screen's work area at 150% (Segoe UI leaves room to spare): the test `the_folder_question_fits_a_1080p_screen_at_150`.
 */
pub const TREE_ROWS_MAX: usize = 8;
/** The fewest, so a vault with one folder still gets a box that reads as a list. */
const TREE_ROWS_MIN: usize = 3;
/** Space between the tree's frame and its rows (clear of the frame's rounded corners). */
const TREE_INSET: f32 = 4.0;
/** Space around a panel's content, and its corner radius. */
const PAD: f32 = 16.0;
/** Under "Your name" when Continue was chosen without one. */
pub const NAME_MISSING: &str = "Type your name to go on.";
/** A checkbox's box, and the space between it and its words. */
pub const CHECK_BOX: f32 = 18.0;
pub const CHECK_GAP: f32 = 10.0;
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
    /** The newcomer's name (a person code) and this computer's name. */
    Names(NamesForm),
    /** What this device keeps of each folder, as a tree. */
    Folders(FoldersForm),
    /**
     * The steps this run shows (`Ui::plan`), ticking off. `cancelling`: Cancel was clicked and the running step is
     * stopping (while the vault's files download, Cancel reads Skip: only the download stops).
     */
    Working { vault: String, steps: Vec<(Step, StepState)>, cancelling: bool },
    /** Obsidian must close first. `updating`: it must close to be updated (the screen says so). */
    CloseObsidian { closing: CloseState, updating: bool },
    Done(Finished),
    /** Why setup stopped, in the flow's own words. */
    Failed { message: String },
}

/** The names question, as the person has filled it in so far. */
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NamesForm {
    /** The vault's name, made dialog-safe. */
    pub vault: String,
    /** A person code: their name is asked, and needed to go on. */
    pub ask_person: bool,
    pub person: String,
    pub device: String,
    /** Go on was chosen with no usable name: the screen says what's missing. */
    pub missing: bool,
    /** The folder question follows (the button says Continue, not Set up). */
    pub more: bool,
}

impl NamesForm {
    /** @description Whether the person may go on: a usable name when it is asked. */
    pub fn ready(&self) -> bool {
        !self.ask_person || clean_name(&self.person).is_some()
    }
}

/** The folder question, as the person has answered it so far. */
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FoldersForm {
    pub vault: String,
    /** The folders, what was chosen for them, and what is open and selected (the window changes it in place). */
    pub tree: FolderTree,
    /** Days before an unused file on demand goes back to a placeholder (one of `QUIET_DAY_CHOICES`). */
    pub quiet_days: u32,
}

impl FoldersForm {
    /** @description Whether the quiet period is asked: some folder is on demand. */
    pub fn asks_quiet_days(&self) -> bool {
        self.tree.any_on_demand()
    }
}

/** A question's input, by what it answers. */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Field {
    /** "Turn on this vault's plugins" on the first question. */
    Trust,
    PersonName,
    DeviceName,
    /** The folder tree (it reads and changes `FoldersForm::tree` itself, so it has no `Value`). */
    Folders,
    QuietDays,
}

/** What an input holds, as the window reads it back. */
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Value {
    Text(String),
    /** The chosen option's index. */
    Chosen(usize),
    Checked(bool),
}

/**
 * @description Puts what an input holds into its screen, so the answer (and a screen rebuilt for another DPI,
 *   or another page) carries what the person typed or chose. A value of the wrong kind, or for a field the
 *   screen doesn't have, changes nothing.
 */
pub fn set_value(screen: &mut Screen, field: Field, value: Value) {
    match (screen, field, value) {
        (Screen::Welcome(offer), Field::Trust, Value::Checked(on)) => offer.trust = on,
        (Screen::Names(form), Field::PersonName, Value::Text(text)) => form.person = text,
        (Screen::Names(form), Field::DeviceName, Value::Text(text)) => form.device = text,
        (Screen::Folders(form), Field::QuietDays, Value::Chosen(chosen)) => {
            if let Some(days) = QUIET_DAY_CHOICES.get(chosen) {
                form.quiet_days = *days;
            }
        }
        _ => {}
    }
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

/** What kind of input, and what it holds now. */
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InputKind {
    /** A one-line text box (an edit control), at most `limit` UTF-16 units. */
    Text { text: String, limit: usize },
    /** A drop-down list (a combo box) of `options`, `chosen` selected. */
    Choice { options: Vec<String>, chosen: usize },
    /** A checkbox, with its words beside it. */
    Check { label: String, checked: bool },
    /** The folder tree (window.rs draws it from `FoldersForm::tree`), `rows` rows of `TREE_ROW` tall. */
    Tree { rows: usize },
}

/** An input: the window makes it a real control (an edit box, a combo box, a checkbox). */
#[derive(Debug, Clone, PartialEq)]
pub struct Input {
    pub field: Field,
    pub kind: InputKind,
    /** Where it sits; a text box sits inside a painted `Shape::Field` frame. */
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
    /** A text box's frame (its edge is the accent while the box has the focus). */
    Field { rect: Rect, field: Field },
}

/** A laid-out screen. Buttons are in Tab order. */
#[derive(Debug, Clone, PartialEq)]
pub struct View {
    pub labels: Vec<Label>,
    pub buttons: Vec<Button>,
    /** The text boxes, lists and checkboxes. Tab order is top to bottom, then left to right, buttons included. */
    pub inputs: Vec<Input>,
    /** The input that has the keyboard focus when the screen appears (else the primary button). */
    pub first_field: Option<Field>,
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
    /** Don't answer yet: a needed answer is missing, and the screen says so. */
    Remind,
}

/** @description The buttons (and close-box action) a screen offers, in Tab order. */
pub fn actions(screen: &Screen) -> Vec<Action> {
    match screen {
        Screen::Checking { .. } | Screen::Working { .. } => vec![Action::Cancel],
        Screen::AskLink { .. } => vec![Action::Continue, Action::Cancel],
        Screen::Welcome(_) => vec![Action::Change, Action::SetUp, Action::Cancel],
        Screen::Names(form) => vec![if form.more { Action::Continue } else { Action::SetUp }, Action::Cancel],
        Screen::Folders(_) => vec![Action::SetUp, Action::Cancel],
        Screen::CloseObsidian { .. } => vec![Action::CloseObsidian, Action::Cancel],
        Screen::Done(_) => vec![Action::Open, Action::Close],
        Screen::Failed { .. } => vec![Action::Close],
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
        Screen::Names(form) if action != Action::Cancel && !form.ready() => Decision::Remind,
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

/** One control of a view, by its place in the view's lists. */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Piece {
    Label(usize),
    Button(usize),
    Input(usize),
}

/**
 * @description Every control of `view` in the order the window creates them: top to bottom, then left to
 *   right. That order is the Tab order, and it puts each input right after the words above or before it,
 *   which is how a screen reader names an input that has no words of its own.
 */
pub fn creation_order(view: &View) -> Vec<Piece> {
    let mut pieces: Vec<(Rect, Piece)> = Vec::new();
    pieces.extend(view.labels.iter().enumerate().map(|(i, l)| (l.rect, Piece::Label(i))));
    pieces.extend(view.buttons.iter().enumerate().map(|(i, b)| (b.rect, Piece::Button(i))));
    pieces.extend(view.inputs.iter().enumerate().map(|(i, input)| (input.rect, Piece::Input(i))));
    // Stable: equal corners keep labels before buttons before inputs.
    pieces.sort_by_key(|(rect, _)| (rect.top, rect.left));
    pieces.into_iter().map(|(_, piece)| piece).collect()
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
        (Step::Join, _) => "Joining the vault",
        (Step::Files, _) => "Downloading the vault's files",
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

    /// An input `height` tall at (x, y), `width` wide; returns its rect.
    #[allow(clippy::too_many_arguments, reason = "the same placement arguments as `text`")]
    fn input(&mut self, field: Field, kind: InputKind, surface: Surface, x: i32, y: i32, width: i32, height: i32) -> Rect {
        let rect = Rect::at(x, y, width, height);
        self.view.inputs.push(Input { field, kind, rect, surface });
        rect
    }

    /**
     * A caption and, under it, a framed text box holding `text`; returns the frame's bottom edge. A `problem`
     * goes between the two in red: as the words right before the box, it is what a screen reader names the box
     * by, so it is read out when the box takes the focus.
     */
    #[allow(clippy::too_many_arguments, reason = "the same placement arguments as `text`")]
    fn text_box(&mut self, caption: &str, problem: Option<&str>, field: Field, text: &str, x: i32, y: i32, width: i32) -> i32 {
        let mut below = self.text(caption, Font::Strong, Ink::Text, Surface::Window, x, y, width, Fit::End);
        if let Some(problem) = problem {
            below = self.text(problem, Font::Strong, Ink::Danger, Surface::Window, x, below + self.px(2.0), width, Fit::Wrap);
        }
        let frame = Rect::at(x, below + self.px(6.0), width, self.px(INPUT_HEIGHT));
        self.view.shapes.push(Shape::Field { rect: frame, field });
        let line = self.measure.size("C:", Font::Body, None).1;
        let inset = self.px(10.0);
        let kind = InputKind::Text { text: text.to_string(), limit: NAME_MAX };
        self.input(field, kind, Surface::Card, frame.left + inset, frame.top + (frame.height() - line) / 2, frame.width() - 2 * inset, line);
        frame.bottom
    }

    /// A checkbox with `label` beside it (wrapping), at (x, y); returns its bottom edge.
    fn check(&mut self, field: Field, label: &str, checked: bool, x: i32, y: i32, width: i32) -> i32 {
        let box_width = self.px(CHECK_BOX + CHECK_GAP);
        let (_, height) = self.measure.size(label, Font::Body, Some(width - box_width));
        let rect = self.input(field, InputKind::Check { label: label.to_string(), checked }, Surface::Window, x, y, width, height.max(self.px(CHECK_BOX)));
        rect.bottom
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
        view: View { labels: Vec::new(), buttons: Vec::new(), inputs: Vec::new(), first_field: None, shapes: Vec::new(), primary: None, escape: None, height: 0 },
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
            let y = if offer.outdated { b.text(OUTDATED, Font::Strong, Ink::Danger, Surface::Window, x, y + b.px(12.0), width, Fit::Wrap) } else { y };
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

            let y = b.check(Field::Trust, TRUST_BOX, offer.trust, x, field.bottom + b.px(18.0), width);
            let note_x = x + b.px(CHECK_BOX + CHECK_GAP);
            let y = b.text(TRUST_NOTE, Font::Small, Ink::Muted, Surface::Window, note_x, y + b.px(2.0), b.width - b.px(MARGIN) - note_x, Fit::Wrap);

            let y = b.text(SETUP_WILL, Font::Small, Ink::Muted, Surface::Window, x, y + b.px(16.0), width, Fit::Wrap);
            b.footer(y, &[(Action::SetUp, if offer.more { "Continue" } else { "Set up" }, true), (Action::Cancel, "Cancel", false)]);
            (b.view.primary, b.view.escape) = (Some(Action::SetUp), Some(Action::Cancel));
        }
        Screen::Names(form) => {
            let mut y = b.header(if form.ask_person { "Who's joining" } else { "Name this computer" });
            if form.ask_person {
                y = b.text(&format!("The others in \u{ab}{}\u{bb} see your name beside what you write.", form.vault), Font::Body, Ink::Text, Surface::Window, x, y, width, Fit::Wrap);
                let problem = form.missing.then_some(NAME_MISSING);
                y = b.text_box("Your name", problem, Field::PersonName, &form.person, x, y + b.px(16.0), width) + b.px(20.0);
            }
            let y = b.text_box("This computer's name", None, Field::DeviceName, &form.device, x, y, width);
            let y = b.text("It tells your devices apart in the vault's list of devices.", Font::Small, Ink::Muted, Surface::Window, x, y + b.px(6.0), width, Fit::Wrap);
            let go = if form.more { (Action::Continue, "Continue", true) } else { (Action::SetUp, "Set up", true) };
            b.footer(y, &[go, (Action::Cancel, "Cancel", false)]);
            (b.view.primary, b.view.escape) = (Some(go.0), Some(Action::Cancel));
            b.view.first_field = Some(if form.ask_person { Field::PersonName } else { Field::DeviceName });
        }
        Screen::Folders(form) => folders(&mut b, form, x, width),
        Screen::Working { vault, steps, cancelling } => {
            let mut y = b.header(&format!("Setting up \u{ab}{vault}\u{bb}"));
            let (mark, gap) = (b.px(MARK), b.px(12.0));
            let label_x = x + mark + gap;
            for &(step, state) in steps {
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
            let cancel = cancel_label(steps, *cancelling);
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
            if let Some(text) = finished.files_text() {
                y = b.text(&text, Font::Body, Ink::Text, Surface::Window, x, y, width, Fit::Wrap) + b.px(4.0);
            }
            for text in [finished.invalid_names_text(), finished.left_in_place_text()].into_iter().flatten() {
                y = b.text(&text, Font::Small, Ink::Muted, Surface::Window, x, y, width, Fit::Wrap) + b.px(4.0);
            }
            if finished.synced.is_some() {
                y += b.px(8.0);
            }
            for text in [finished.space_text(), finished.clock_text(), finished.unlisted_text(), finished.obsidian_text()].into_iter().flatten() {
                y = b.panel(y, Surface::Danger, Some(Stripe::Danger), |b, x, y, width| {
                    b.text(&text, Font::Body, Ink::Text, Surface::Danger, x, y, width, Fit::Wrap)
                }) + b.px(12.0);
            }
            for text in [finished.answers_lost_text(), finished.trust_failed_text()].into_iter().flatten() {
                y = b.text(&text, Font::Small, Ink::Muted, Surface::Window, x, y, width, Fit::Wrap) + b.px(12.0);
            }
            let y = b.panel(y, Surface::Tint, Some(Stripe::Accent), |b, x, y, width| {
                if finished.plugins_on {
                    return b.text(finished.plugins_on_text(), Font::Body, Ink::Text, Surface::Tint, x, y, width, Fit::Wrap);
                }
                let below = b.text(TRUST_ASK, Font::Body, Ink::Text, Surface::Tint, x, y, width, Fit::Wrap);
                let below = b.text(TRUST_CHOICE, Font::Address, Ink::Accent, Surface::Tint, x, below + b.px(6.0), width, Fit::Wrap);
                b.text(finished.trust_why(), Font::Small, Ink::Muted, Surface::Tint, x, below + b.px(6.0), width, Fit::Wrap)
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

/**
 * @description The steps screen's one button: Cancel, or Skip while the vault's files download (only the download
 *   stops, and setup goes on: `Progress::take_cancel`), and what it says once clicked.
 */
pub fn cancel_label(steps: &[(Step, StepState)], cancelling: bool) -> &'static str {
    let downloading = steps.iter().any(|&(step, state)| step == Step::Files && state.is_running());
    match (downloading, cancelling) {
        (true, false) => "Skip",
        (true, true) => "Skipping\u{2026}",
        (false, false) => "Cancel",
        (false, true) => "Cancelling\u{2026}",
    }
}

/** @description "12 files, 3.4 MB" (no size when it is 0: notes have none the server knows). */
pub fn folder_facts(files: u64, bytes: u64) -> String {
    let files = if files == 1 { "1 file".to_string() } else { format!("{files} files") };
    if bytes == 0 {
        return files;
    }
    format!("{files}, {}", crate::ui::size(bytes))
}

/** What a click on a tree row hit. */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TreePart {
    /** The expander of a folder with subfolders. */
    Chevron,
    /** The mode icon: opens the mode menu. */
    Mode,
    /** Anywhere else: selects the row. */
    Row,
}

/** Where a folder tree row's parts are, in the tree control's own pixels (the plugin's Sharing view's row). */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TreeRow {
    pub rect: Rect,
    /** The expander's box (18 DIP); its icon is 14 DIP in the middle. */
    pub chevron: Rect,
    /** The folder icon (14 DIP). */
    pub icon: Rect,
    /** The name, then its facts on the right, ellipsised to fit. */
    pub text: Rect,
    /** The mode button's box (22 DIP); its icon is 14 DIP in the middle. */
    pub mode: Rect,
}

impl TreeRow {
    /** @description Which part of the row `x` is on (the window takes a chevron hit on a folder without subfolders as a row hit). */
    pub fn part(&self, x: i32) -> TreePart {
        if (self.mode.left..self.mode.right).contains(&x) {
            TreePart::Mode
        } else if (self.chevron.left..self.chevron.right).contains(&x) {
            TreePart::Chevron
        } else {
            TreePart::Row
        }
    }
}

/**
 * @description The parts of the tree row in slot `slot` (0: the top one on show) for a folder at `depth`:
 *   8 DIP + 16 per level in, then the chevron, the folder icon and the name 6 DIP apart, and the mode button
 *   8 DIP from the right. However deep the folder, its indent stops where 48 DIP are left for its name, so the
 *   icons never reach the mode button.
 * @param width - the tree control's client width
 */
pub fn tree_row(scale: f32, width: i32, slot: usize, depth: usize) -> TreeRow {
    let px = |dip: f32| (dip * scale).round() as i32;
    let height = px(TREE_ROW);
    let rect = Rect::at(0, slot as i32 * height, width, height);
    let centred = |size: i32, left: i32| Rect::at(left, rect.top + (height - size) / 2, size, size);
    let mode = centred(px(22.0), width - px(8.0) - px(22.0));
    let deepest = mode.left - px(6.0 + 48.0 + 6.0 + 14.0 + 6.0 + 18.0);
    let chevron = centred(px(18.0), px(8.0 + 16.0 * depth as f32).min(deepest).max(0));
    let icon = centred(px(14.0), chevron.right + px(6.0));
    let text = Rect { left: icon.right + px(6.0), top: rect.top, right: (mode.left - px(6.0)).max(icon.right + px(6.0)), bottom: rect.bottom };
    TreeRow { rect, chevron, icon, text, mode }
}

/**
 * @description A row's name (made safe as every name from the server is) and its muted facts: a folder's files and
 *   size, with a word for subfolders the server's list left out (they follow the folder); a file's size, or
 *   nothing for a note (the server knows no size for one).
 */
pub fn tree_row_words(node: &Node) -> (String, String) {
    let facts = match node.file {
        true if node.bytes == 0 => String::new(),
        true => crate::ui::size(node.bytes),
        false => folder_facts(node.files, node.bytes),
    };
    let facts = if node.more { format!("{facts} \u{b7} more folders inside") } else { facts };
    (crate::join_server::label(&node.name, "?"), facts)
}

/** @description How many rows the folder question's tree shows at once for `tree`. */
pub fn tree_rows(tree: &FolderTree) -> usize {
    tree.len().clamp(TREE_ROWS_MIN, TREE_ROWS_MAX)
}

/// The folder question: the folders as a tree (each with what this device keeps of it), and the quiet period
/// when some folder is on demand.
fn folders(b: &mut Builder, form: &FoldersForm, x: i32, width: i32) {
    let y = b.header("What this device keeps");
    let y = b.text(
        &format!("Choose what this device keeps of \u{ab}{}\u{bb}. A folder's choice covers everything in it, unless you choose for a subfolder or file too. You can change it later in Oxidian.", form.vault),
        Font::Body,
        Ink::Text,
        Surface::Window,
        x,
        y,
        width,
        Fit::Wrap,
    );
    let rows = tree_rows(&form.tree);
    let inset = b.px(TREE_INSET);
    let frame = Rect::at(x, y + b.px(16.0), width, rows as i32 * b.px(TREE_ROW) + 2 * inset);
    b.view.shapes.push(Shape::Field { rect: frame, field: Field::Folders });
    b.input(Field::Folders, InputKind::Tree { rows }, Surface::Card, frame.left + inset, frame.top + inset, frame.width() - 2 * inset, rows as i32 * b.px(TREE_ROW));
    let mut y = frame.bottom;

    if form.asks_quiet_days() {
        // The plugin's own setting, in its own words (SyncSettings.svelte), less what only the plugin has.
        let row = y + b.px(16.0);
        let days: Vec<String> = QUIET_DAY_CHOICES.iter().map(|days| quiet_label(*days)).collect();
        let widest = days.iter().map(|day| b.measure.size(day, Font::Body, None).0).max().unwrap_or(0);
        let (gap, list, list_width) = (b.px(12.0), b.px(INPUT_HEIGHT), widest + b.px(48.0));
        let label_width = width - list_width - gap;
        let below = b.text(QUIET_NAME, Font::Body, Ink::Text, Surface::Window, x, row, label_width, Fit::Wrap);
        let below = b.text(QUIET_WHY, Font::Small, Ink::Muted, Surface::Window, x, below + b.px(2.0), label_width, Fit::Wrap);
        let chosen = QUIET_DAY_CHOICES.iter().position(|days| *days == form.quiet_days).unwrap_or(0);
        let list_rect = b.input(Field::QuietDays, InputKind::Choice { options: days, chosen }, Surface::Window, x + label_width + gap, row, list_width, list);
        y = below.max(list_rect.bottom);
    }

    b.footer(y, &[(Action::SetUp, "Set up", true), (Action::Cancel, "Cancel", false)]);
    (b.view.primary, b.view.escape) = (Some(Action::SetUp), Some(Action::Cancel));
    b.view.first_field = (!form.tree.is_empty()).then_some(Field::Folders);
}

/** The quiet period's name and what it means: the plugin's setting "Files on demand go back to placeholders". */
pub const QUIET_NAME: &str = "Files on demand go back to placeholders";
pub const QUIET_WHY: &str =
    "Files on demand download when you open them, and are cleared again once unused this long, as long as every change is sent.";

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
        Offer { server: "https://sync.example.com".into(), vault: vault.into(), who: who.into(), outdated: false, folder: PathBuf::from(r"C:\Users\Basia\Documents\Family"), plain: String::new(), trust: false, more: false }
    }

    fn names(ask_person: bool, person: &str, missing: bool) -> NamesForm {
        NamesForm { vault: "Family".into(), ask_person, person: person.into(), device: "BASIA-LAPTOP".into(), missing, more: true }
    }

    /// `count` top-level folders, the second on demand when `demand`.
    fn folders_form(count: usize, demand: bool) -> FoldersForm {
        let folders: Vec<crate::join_choices::Folder> =
            (0..count).map(|i| crate::join_choices::Folder { path: format!("Folder {i} with a rather long name to cut"), files: i as u64, bytes: (i as u64) << 20, more: false }).collect();
        let mut tree = FolderTree::new(&folders);
        if demand {
            tree.choose(1, crate::join_choices::Mode::Demand);
        }
        FoldersForm { vault: "Family".into(), tree, quiet_days: 7 }
    }

    /** The six steps of a run that joins the vault itself, the downloading one `files`. */
    fn joined_steps(files: StepState) -> Vec<(Step, StepState)> {
        let states = [StepState::Done, StepState::Done, StepState::Skipped, StepState::Done, files, StepState::Waiting];
        Step::ALL.into_iter().zip(states).collect()
    }

    /** A joined finish with every warning it can carry. */
    fn tallest_joined() -> Finished {
        Finished {
            vault: "Family".into(),
            folder: PathBuf::from(r"C:\Docs\Family"),
            unlisted: None,
            old_obsidian: Some(format!("Setup couldn't update this computer's Obsidian 1.7.6 to 1.15.1. Details: {}", "x".repeat(300))),
            plugins_on: false,
            trust_failed: None,
            answers_lost: None,
            synced: Some(crate::ui::Synced { files_total: Some(5678), files_here: 5678, invalid_names: 0, left_in_place: 0, notes_only: false, clock_skew_ms: None }),
        }
    }

    /** The first question of a program the server calls too old. */
    fn old_offer() -> Offer {
        Offer { outdated: true, ..offer("Family", "Arthur made this link to add this computer for Basia to the Obsidian vault \u{ab}Family\u{bb}.") }
    }

    fn every_screen() -> Vec<Screen> {
        let long = "W".repeat(60);
        vec![
            Screen::Checking { server: "https://sync.example.com".into() },
            Screen::AskLink { again: true },
            Screen::Welcome(offer("Family", "Arthur invited you to the Obsidian vault \u{ab}Family\u{bb}.")),
            Screen::Welcome(offer(&long, &format!("{long} made this link to add this computer for {long} to the Obsidian vault \u{ab}{long}\u{bb}."))),
            Screen::Working { vault: "Family".into(), steps: Step::PLAIN.into_iter().zip([StepState::Done, StepState::Done, StepState::Running, StepState::Waiting]).collect(), cancelling: false },
            Screen::CloseObsidian { closing: CloseState::DidNotClose, updating: false },
            Screen::Done(Finished { vault: "Family".into(), folder: PathBuf::from(r"C:\Docs\Family"), unlisted: Some("access denied".into()), old_obsidian: None, plugins_on: false, trust_failed: None, answers_lost: None, synced: None }),
            Screen::Failed { message: "Couldn't download the vault. Check the internet connection.\n\nDetails: ".to_string() + &"x".repeat(2000) },
            // Updating an older Obsidian: its step, why it must close, and both warnings at once (the tallest finish).
            Screen::Working { vault: "Family".into(), steps: Step::PLAIN.into_iter().zip([StepState::Done, StepState::Done, StepState::Updating, StepState::Waiting]).collect(), cancelling: false },
            Screen::CloseObsidian { closing: CloseState::Closing, updating: true },
            Screen::Done(Finished {
                vault: "Family".into(),
                folder: PathBuf::from(r"C:\Docs\Family"),
                unlisted: Some("access denied".into()),
                old_obsidian: Some(format!("Setup couldn't update this computer's Obsidian 1.7.6 to 1.15.1. Details: {}", "x".repeat(300))),
                plugins_on: false,
                trust_failed: Some(format!("Obsidian's settings changed while setup read them. Details: {}", "y".repeat(200))),
                answers_lost: Some("Couldn't write C:\\Docs\\Family\\.oxidian\\join.json.".into()),
                synced: None,
            }),
            // The newcomer's questions: a person (name missing), a device, and folders over two pages with
            // one on demand (so the quiet period shows).
            Screen::Names(names(true, "", true)),
            Screen::Names(names(false, "", false)),
            Screen::Folders(folders_form(40, true)),
            Screen::Folders(folders_form(3, false)),
            // The plugins were turned on: no word of Obsidian's question.
            Screen::Done(Finished { vault: "Family".into(), folder: PathBuf::from(r"C:\Docs\Family"), unlisted: None, old_obsidian: None, plugins_on: true, trust_failed: None, answers_lost: None, synced: None }),
            // Setup joins the vault itself: six steps, the files downloading (Skip), and the tallest such finish.
            Screen::Working { vault: "Family".into(), steps: joined_steps(StepState::Running), cancelling: true },
            Screen::Done(Finished {
                synced: Some(crate::ui::Synced { files_total: Some(5678), files_here: 5000, invalid_names: 12, left_in_place: 3, notes_only: true, clock_skew_ms: Some(-7 * 60_000) }),
                ..tallest_joined()
            }),
            // This program is too old for the server.
            Screen::Welcome(old_offer()),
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
                let mut solid: Vec<Rect> = view.labels.iter().map(|l| l.rect).chain(view.buttons.iter().map(|b| b.rect)).chain(view.inputs.iter().map(|i| i.rect)).collect();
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
            [
                None,
                Some(Action::Continue),
                Some(Action::SetUp),
                Some(Action::SetUp),
                None,
                Some(Action::CloseObsidian),
                Some(Action::Open),
                Some(Action::Close),
                None,
                Some(Action::CloseObsidian),
                Some(Action::Open),
                Some(Action::Continue),
                Some(Action::Continue),
                Some(Action::SetUp),
                Some(Action::SetUp),
                Some(Action::Open),
                None,
                Some(Action::Open),
                Some(Action::SetUp)
            ],
            "the link check and the steps focus no button: Enter there must never reach Cancel"
        );
    }

    #[test]
    fn cancel_on_the_steps_never_closes_the_window_and_only_asks_while_allowed() {
        let working = |cancelling| Screen::Working { vault: "V".into(), steps: Step::PLAIN.into_iter().zip([StepState::Done, StepState::Running, StepState::Waiting, StepState::Waiting]).collect(), cancelling };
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
            for action in actions(screen) {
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
            for input in &view.inputs {
                assert!(view.shapes.iter().all(|s| !matches!(s, Shape::Field { field, .. } if *field == input.field)) || matches!(input.kind, InputKind::Text { .. } | InputKind::Tree { .. }), "only a text box and the tree have a frame");
            }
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
            Screen::Done(Finished { vault: "Family".into(), folder: folder.clone(), unlisted: Some(format!("couldn't write {}", folder.display())), old_obsidian: Some(format!("Couldn't save to {}.", folder.display())), plugins_on: false, trust_failed: None, answers_lost: None, synced: None }),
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
    fn the_finish_names_the_trust_choice_unless_the_plugins_are_on_and_a_long_error_scrolls_in_its_box() {
        let done = layout(&every_screen()[6], 1.0, &Fixed(1.0));
        assert!(done.labels.iter().any(|l| l.text == TRUST_CHOICE && l.ink == Ink::Accent));
        assert!(!done.labels.iter().any(|l| l.text == crate::ui::PLUGINS_ON));
        let on = layout(&every_screen()[15], 1.0, &Fixed(1.0));
        assert!(on.labels.iter().any(|l| l.text == crate::ui::PLUGINS_ON), "the plugins are on: it says so");
        assert!(!on.labels.iter().any(|l| [TRUST_ASK, TRUST_CHOICE, crate::ui::TRUST_WHY].contains(&l.text.as_str())), "and nothing of Obsidian's question");
        let failed_trust = layout(&every_screen()[10], 1.0, &Fixed(1.0));
        assert!(failed_trust.labels.iter().any(|l| l.text.starts_with("Setup couldn't turn on the vault's plugins itself")));
        assert!(failed_trust.labels.iter().any(|l| l.text == TRUST_CHOICE), "it failed: what to choose in Obsidian stays");
        assert!(done.labels.iter().any(|l| l.text.contains("access denied")));
        assert_eq!(done.primary, Some(Action::Open));

        let failed = layout(&every_screen()[7], 1.0, &Fixed(1.0));
        let message = failed.labels.iter().find(|l| l.selectable).expect("the message can be selected");
        assert!(message.rect.height() <= 200 && message.scrolls, "capped; the box scrolls");
        let short = layout(&Screen::Failed { message: "Setup was stopped.".into() }, 1.0, &Fixed(1.0));
        assert!(!short.labels.iter().any(|l| l.scrolls), "a short message has no scroll bar");
        assert_eq!(failed.height, HEIGHT as i32);
    }

    /// What Tab visits, in order: the buttons' actions and the inputs' fields.
    fn tab_stops(view: &View) -> Vec<String> {
        creation_order(view)
            .into_iter()
            .filter_map(|piece| match piece {
                Piece::Button(i) => Some(format!("{:?}", view.buttons[i].action)),
                Piece::Input(i) => Some(format!("{:?}", view.inputs[i].field)),
                Piece::Label(_) => None,
            })
            .collect()
    }

    #[test]
    fn the_welcome_has_the_plugins_box_unticked_between_the_folder_and_set_up() {
        let view = layout(&every_screen()[2], 1.0, &Fixed(1.0));
        let trust = view.inputs.iter().find(|i| i.field == Field::Trust).expect("the box is on the first screen");
        assert_eq!(trust.kind, InputKind::Check { label: TRUST_BOX.into(), checked: false }, "unticked unless the person ticks it");
        assert_eq!(tab_stops(&view), ["Change", "Trust", "SetUp", "Cancel"]);
        assert!(view.labels.iter().any(|l| l.text == TRUST_NOTE && l.rect.top >= trust.rect.bottom));
        let mut ticked = every_screen()[2].clone();
        set_value(&mut ticked, Field::Trust, Value::Checked(true));
        let view = layout(&ticked, 1.0, &Fixed(1.0));
        assert!(view.inputs.iter().any(|i| i.kind == InputKind::Check { label: TRUST_BOX.into(), checked: true }), "a tick survives a rebuild");

        let Screen::Welcome(mut offer) = every_screen()[2].clone() else { unreachable!() };
        assert_eq!(view.buttons.iter().find(|b| b.action == Action::SetUp).map(|b| b.label.as_str()), Some("Set up"));
        offer.more = true;
        let more = layout(&Screen::Welcome(offer), 1.0, &Fixed(1.0));
        assert_eq!(more.buttons.iter().find(|b| b.action == Action::SetUp).map(|b| b.label.as_str()), Some("Continue"), "questions follow");
    }

    #[test]
    fn a_person_must_give_a_name_to_go_on_and_a_device_needs_none() {
        let empty = Screen::Names(names(true, "  ", false));
        assert_eq!(decide(&empty, true, false, false, Action::Continue), Decision::Remind);
        assert_eq!(decide(&empty, true, false, false, Action::Cancel), Decision::Answer, "Cancel always goes");
        assert_eq!(decide(&Screen::Names(names(true, "Basia", false)), true, false, false, Action::Continue), Decision::Answer);
        let device = Screen::Names(NamesForm { device: String::new(), ..names(false, "", false) });
        assert_eq!(decide(&device, true, false, false, Action::Continue), Decision::Answer, "an empty device name: the plugin uses the computer's");

        let view = layout(&Screen::Names(names(true, "", true)), 1.0, &Fixed(1.0));
        assert_eq!(view.first_field, Some(Field::PersonName), "typing starts in the name");
        assert_eq!(tab_stops(&view), ["PersonName", "DeviceName", "Continue", "Cancel"]);
        assert!(view.labels.iter().any(|l| l.text == NAME_MISSING && l.ink == Ink::Danger));
        // The reminder comes right before the name's box in creation order: a screen reader names the box by it.
        let order = creation_order(&view);
        let at = order.iter().position(|p| matches!(p, Piece::Input(i) if view.inputs[*i].field == Field::PersonName)).unwrap();
        assert!(matches!(order[at - 1], Piece::Label(i) if view.labels[i].text == NAME_MISSING), "{order:?}");
        assert!(view.inputs.iter().any(|i| i.field == Field::DeviceName && i.kind == InputKind::Text { text: "BASIA-LAPTOP".into(), limit: NAME_MAX }));
        // Each text box sits in its frame, right after its caption.
        for input in &view.inputs {
            let frame = view.shapes.iter().find_map(|s| match s {
                Shape::Field { rect, field } if *field == input.field => Some(*rect),
                _ => None,
            });
            let frame = frame.expect("a frame");
            assert!(frame.left < input.rect.left && input.rect.right < frame.right && frame.top <= input.rect.top && input.rect.bottom <= frame.bottom);
        }
        let device = layout(&Screen::Names(NamesForm { more: false, ..names(false, "", false) }), 1.0, &Fixed(1.0));
        assert_eq!(tab_stops(&device), ["DeviceName", "SetUp", "Cancel"], "no person name for a device; Set up when nothing follows");
    }

    #[test]
    fn the_folders_are_one_tree_and_the_quiet_period_shows_only_for_a_folder_on_demand() {
        let many = layout(&Screen::Folders(folders_form(40, true)), 1.0, &Fixed(1.0));
        assert_eq!(tab_stops(&many), ["Folders", "QuietDays", "SetUp", "Cancel"], "one tree, however many folders: no pages");
        assert_eq!(many.first_field, Some(Field::Folders));
        let tree = many.inputs.iter().find(|i| i.field == Field::Folders).expect("the tree");
        assert_eq!(tree.kind, InputKind::Tree { rows: TREE_ROWS_MAX }, "40 folders scroll inside the most rows");
        assert_eq!(tree.rect.height(), TREE_ROWS_MAX as i32 * TREE_ROW as i32);
        let frame = many.shapes.iter().find_map(|s| match s {
            Shape::Field { rect, field: Field::Folders } => Some(*rect),
            _ => None,
        });
        let frame = frame.expect("the tree sits in a frame that shows the focus");
        assert!(frame.left < tree.rect.left && tree.rect.right < frame.right && frame.top < tree.rect.top && tree.rect.bottom < frame.bottom);
        assert!(many.labels.iter().any(|l| l.text == QUIET_NAME) && many.labels.iter().any(|l| l.text == QUIET_WHY));
        let Some(Input { kind: InputKind::Choice { options, chosen }, .. }) = many.inputs.iter().find(|i| i.field == Field::QuietDays) else { panic!("a list") };
        assert_eq!((options[*chosen].as_str(), options.len()), ("After 7 days", QUIET_DAY_CHOICES.len()));

        let few = layout(&Screen::Folders(folders_form(1, false)), 1.0, &Fixed(1.0));
        assert_eq!(tab_stops(&few), ["Folders", "SetUp", "Cancel"], "nothing on demand: no quiet period");
        assert!(few.inputs.iter().any(|i| i.kind == InputKind::Tree { rows: 3 }), "one folder still gets a box that reads as a list");
        assert!(!few.labels.iter().any(|l| l.text == QUIET_NAME));

        let mut quiet = Screen::Folders(folders_form(3, true));
        set_value(&mut quiet, Field::QuietDays, Value::Chosen(0));
        let Screen::Folders(form) = &quiet else { unreachable!() };
        assert_eq!(form.quiet_days, 0);
    }

    /// The first question says it in words of its own, and only when this program is too old.
    #[test]
    fn an_old_program_says_so_on_the_first_question() {
        let old = layout(&Screen::Welcome(old_offer()), 1.5, &Fixed(1.5));
        assert!(old.labels.iter().any(|l| l.text == OUTDATED));
        let fit = layout(&Screen::Welcome(Offer { outdated: false, ..old_offer() }), 1.5, &Fixed(1.5));
        assert!(!fit.labels.iter().any(|l| l.text == OUTDATED));
    }

    /// The folder question is the tallest screen; at 150% it must fit a 1080p screen's work area (1032 px less a
    /// 31 DIP title bar), measured with the stand-in font, which is wider than Segoe UI.
    #[test]
    fn the_folder_question_fits_a_1080p_screen_at_150() {
        /** The tallest client area that fits, in DIP. */
        const HEIGHT_MAX: f32 = 655.0;
        for (count, demand) in [(40, true), (2, true), (40, false)] {
            let view = layout(&Screen::Folders(folders_form(count, demand)), 1.5, &Fixed(1.5));
            assert!(view.height <= (HEIGHT_MAX * 1.5) as i32, "{count} folders: {} px", view.height);
        }
        const { assert!((HEIGHT_MAX + 31.0) * 1.5 <= 1032.0) };
    }

    #[test]
    fn a_tree_row_is_laid_out_as_the_plugins_and_hit_by_its_parts() {
        let row = tree_row(1.0, 480, 2, 1);
        assert_eq!(row.rect, Rect::at(0, 60, 480, 30), "the third row on show");
        assert_eq!((row.chevron.left, row.chevron.width()), (24, 18), "8 + 16 per level in");
        assert_eq!((row.icon.left, row.icon.width()), (48, 14));
        assert_eq!((row.mode.right, row.mode.width()), (472, 22), "8 from the right");
        assert_eq!(row.text.left, 68);
        assert!(row.chevron.top > row.rect.top && row.mode.bottom < row.rect.bottom, "centred in the row");
        assert_eq!([row.part(30), row.part(100), row.part(460)], [TreePart::Chevron, TreePart::Row, TreePart::Mode]);
        let wide = tree_row(1.5, 720, 0, 0);
        assert_eq!((wide.rect.height(), wide.mode.width(), wide.chevron.left), (45, 33, 12), "scaled");
        let deep = tree_row(1.0, 480, 0, 40);
        assert!(deep.icon.right < deep.mode.left && deep.text.width() >= 48, "a very deep folder keeps room for its name, clear of the mode button");
        assert_eq!(deep.chevron.left, tree_row(1.0, 480, 0, 60).chevron.left, "the indent stops growing");
        let narrow = tree_row(1.0, 120, 0, 9);
        assert!(narrow.chevron.left >= 0 && narrow.text.right >= narrow.text.left, "a row too narrow for anything still lays out");
    }

    #[test]
    fn a_folder_name_is_shown_on_one_line_with_its_facts() {
        let tree = FolderTree::new(&[crate::join_choices::Folder { path: "Two\nlines\u{202E}".into(), files: 12, bytes: 3_565_158, more: false }]);
        assert_eq!(tree_row_words(tree.node(0)), ("Two lines".to_string(), "12 files, 3.4 MB".to_string()));
        let cut = FolderTree::new(&[crate::join_choices::Folder { path: "Big".into(), files: 1, bytes: 0, more: true }]);
        assert_eq!(tree_row_words(cut.node(0)).1, "1 file \u{b7} more folders inside", "subfolders the list left out are named");
        let files = [crate::join_choices::VaultFile { path: "Big/a.md".into(), size: 0 }, crate::join_choices::VaultFile { path: "Big/b\u{202E}.png".into(), size: 3_565_158 }];
        let with_files = FolderTree::with_files(&[crate::join_choices::Folder { path: "Big".into(), files: 2, bytes: 3_565_158, more: false }], &files);
        assert_eq!(tree_row_words(with_files.node(1)), ("a.md".to_string(), String::new()), "a note: no size to show");
        assert_eq!(tree_row_words(with_files.node(2)), ("b.png".to_string(), "3.4 MB".to_string()), "a file's own size, its name made safe");
    }

    #[test]
    fn a_folders_facts_name_its_files_and_size() {
        assert_eq!(folder_facts(1, 0), "1 file");
        assert_eq!(folder_facts(12, 3_565_158), "12 files, 3.4 MB");
        assert_eq!(folder_facts(3, 200), "3 files, 1.0 KB");
        assert_eq!(folder_facts(9, 12 << 30), "9 files, 12 GB");
    }

    /// While the vault's files download, the steps screen's button is Skip (Cancel there only stops the download),
    /// and Cancel again for every other step; the six steps are named as the design names them.
    #[test]
    fn the_download_step_offers_skip_and_every_other_step_cancel() {
        assert_eq!(cancel_label(&joined_steps(StepState::Running), false), "Skip");
        assert_eq!(cancel_label(&joined_steps(StepState::Running), true), "Skipping\u{2026}");
        assert_eq!(cancel_label(&joined_steps(StepState::Done), false), "Cancel");
        assert_eq!(cancel_label(&joined_steps(StepState::Waiting), true), "Cancelling\u{2026}");
        let plain: Vec<_> = Step::PLAIN.into_iter().map(|step| (step, StepState::Running)).collect();
        assert_eq!(cancel_label(&plain, false), "Cancel", "no download in today's flow");

        let view = layout(&Screen::Working { vault: "Family".into(), steps: joined_steps(StepState::Running), cancelling: false }, 1.0, &Fixed(1.0));
        let texts: Vec<&str> = view.labels.iter().map(|l| l.text.as_str()).collect();
        for label in ["Joining the vault", "Downloading the vault's files", "Adding it to Obsidian", "Obsidian is already installed"] {
            assert!(texts.contains(&label), "{label} in {texts:?}");
        }
        assert_eq!(view.labels.iter().filter(|l| l.live).count(), 1, "one live line: the download's");
        assert!(view.buttons.iter().any(|b| b.label == "Skip"), "{:?}", view.buttons.iter().map(|b| &b.label).collect::<Vec<_>>());

        let plain = layout(&Screen::Working { vault: "Family".into(), steps: Step::PLAIN.into_iter().map(|s| (s, StepState::Waiting)).collect(), cancelling: false }, 1.0, &Fixed(1.0));
        assert!(!plain.labels.iter().any(|l| l.text == "Joining the vault" || l.text == "Downloading the vault's files"), "today's flow shows four steps");
    }

    /// A joined finish says how many files are here, which names Windows can't hold and that the clock is off (a
    /// warning panel: sync waits on it), and words the trust choice for an Oxidian that is already paired.
    #[test]
    fn a_joined_finish_counts_the_files_and_warns_of_names_and_the_clock() {
        let finished = Finished { synced: Some(crate::ui::Synced { files_total: Some(5678), files_here: 5000, invalid_names: 12, left_in_place: 0, notes_only: false, clock_skew_ms: Some(-7 * 60_000) }), old_obsidian: None, ..tallest_joined() };
        let view = layout(&Screen::Done(finished.clone()), 1.0, &Fixed(1.0));
        let label = |text: &str| view.labels.iter().find(|l| l.text == text).unwrap_or_else(|| panic!("{text:?} not shown"));
        assert_eq!(label("5,000 of 5,678 files are here; Oxidian downloads the rest when Obsidian opens.").ink, Ink::Text);
        assert_eq!(label("12 files have names Windows can't use.").ink, Ink::Muted);
        assert_eq!(label(&finished.clock_text().unwrap()).surface, Surface::Danger, "the clock is a warning");
        assert!(view.labels.iter().any(|l| l.text == crate::ui::TRUST_WHY_JOINED));
        assert!(!view.labels.iter().any(|l| l.text == crate::ui::TRUST_WHY));

        let on = layout(&Screen::Done(Finished { plugins_on: true, ..finished }), 1.0, &Fixed(1.0));
        assert!(on.labels.iter().any(|l| l.text == crate::ui::PLUGINS_ON_JOINED));
    }
}
