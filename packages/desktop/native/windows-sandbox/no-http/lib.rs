//! Stands in for Codex's web client, of which the sandbox only needs two type names. Nothing here can reach a network.
use std::time::Duration;

#[derive(Debug)]
pub struct HttpError;
impl std::fmt::Display for HttpError { fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { f.write_str("no web client in this build") } }
impl std::error::Error for HttpError {}
impl HttpError { pub fn status(&self) -> Option<http::StatusCode> { None } }

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RetryAfter(Duration);
impl RetryAfter { pub fn remaining_delay(self) -> Duration { self.0 } }
