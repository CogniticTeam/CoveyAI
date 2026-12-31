//! Stands in for Codex's telemetry. Covey's sandbox helper runs as administrator once and measures nothing and sends nothing.
use std::collections::BTreeMap;

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct StatsigMetricsSettings { pub environment: String }
pub fn global_statsig_metrics_settings() -> Option<StatsigMetricsSettings> { None }

pub struct Metrics(BTreeMap<(), ()>);
impl Metrics { pub fn counter(&self, _name: &str, _inc: i64, _tags: &[(&str, &str)]) -> Result<(), std::convert::Infallible> { Ok(()) } }
pub fn global() -> Option<Metrics> { None }

pub enum BlockingMetricsDestination { Statsig }
pub struct BlockingHttpService<'a> { pub environment: &'a str, pub name: &'a str, pub version: &'a str }
impl BlockingHttpService<'_> { pub fn metrics(self, _to: BlockingMetricsDestination) -> Result<Option<OtelProvider>, std::convert::Infallible> { Ok(None) } }
pub struct OtelProvider;
impl OtelProvider { pub fn metrics(&self) -> Option<Metrics> { None } pub fn shutdown(&self) {} }
