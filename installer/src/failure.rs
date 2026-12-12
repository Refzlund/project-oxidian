/*
    ──────────────────────────────
              Failures
    ──────────────────────────────
    One error type for the whole program: a sentence for the person running it, and the technical cause
    under it. main() is the only boundary: it shows the sentence (and the cause, under "Details").
*/

use std::error::Error;
use std::fmt;

/** Why setup stopped. */
#[derive(Debug)]
pub enum Failure {
    /** The person chose Cancel; nothing to report. */
    Cancelled,
    /** Something went wrong. */
    Error {
        /** What happened, for the person running setup, in plain words. */
        message: String,
        /** The technical cause, shown under "Details" so a report can name it. */
        cause: Option<Box<dyn Error + Send + Sync>>,
    },
}

/** A result whose error is a `Failure`. */
pub type Result<T> = std::result::Result<T, Failure>;

/** @description A failure with only a message (no underlying cause). */
pub fn fail(message: impl Into<String>) -> Failure {
    Failure::Error { message: message.into(), cause: None }
}

impl fmt::Display for Failure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Failure::Cancelled => write!(f, "Setup was cancelled."),
            Failure::Error { message, cause: None } => write!(f, "{message}"),
            Failure::Error { message, cause: Some(cause) } => write!(f, "{message}\n\nDetails: {cause}"),
        }
    }
}

/** Adds the person-facing sentence to any error, keeping the error as the cause. */
pub trait Context<T> {
    /** @description Wraps an error as a `Failure` whose message is `message` and whose cause is the error. */
    fn context(self, message: impl Into<String>) -> Result<T>;
}

impl<T, E: Error + Send + Sync + 'static> Context<T> for std::result::Result<T, E> {
    fn context(self, message: impl Into<String>) -> Result<T> {
        self.map_err(|e| Failure::Error { message: message.into(), cause: Some(Box::new(e)) })
    }
}
