//! Natural-language calculator engine.
//!
//! Powers the calculator built-in feature. The pipeline runs cheap
//! specialized handlers (colors, bases, percent phrases, ratios, dates,
//! timezones) before falling back to fend-core for math, unit, and
//! currency expressions. All evaluation lives here in Rust — the TS
//! extension only renders `CalcResult`s.

pub mod colors;
pub mod cooking;
pub mod currency;
pub mod dates;
pub mod engine;
pub mod extras;
pub mod format;
pub mod locale;
pub mod normalize;
pub mod percent;
pub mod timezone;

use std::collections::HashMap;
use std::sync::{Arc, RwLock};
use std::time::SystemTime;

use chrono::{DateTime, NaiveDate, NaiveTime, Utc};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};

/// Category of a calculator answer. Drives icon selection in the UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum CalcKind {
    Math,
    Unit,
    Currency,
    Date,
    Time,
    Base,
    Color,
    Percent,
    Ratio,
}

/// One calculator answer, ready for display.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CalcResult {
    /// Main display value, e.g. `"177.8 cm"`.
    pub value: String,
    /// Supporting line, e.g. the resolved date or the rate used.
    pub detail: String,
    pub kind: CalcKind,
}

impl CalcResult {
    pub fn new(value: impl Into<String>, detail: impl Into<String>, kind: CalcKind) -> Self {
        Self {
            value: value.into(),
            detail: detail.into(),
            kind,
        }
    }
}

/// Everything time- and rate-dependent the pipeline needs, injected so
/// tests are deterministic.
pub struct EvalContext {
    pub rates: Option<Arc<HashMap<String, f64>>>,
    /// Human-readable age of the rates cache, e.g. `"2 h"`.
    pub rates_age: Option<String>,
    /// Target for bare-amount queries like `50 usd` (user preference).
    pub preferred_currency: String,
    /// How the user writes numbers: `1,234.56` or `1.234,56`.
    pub number_format: locale::NumberFormat,
    pub today: NaiveDate,
    pub now_time: NaiveTime,
    pub now_utc: DateTime<Utc>,
    pub local_tz: Tz,
}

impl EvalContext {
    /// Build a context from the real clock and the given rates snapshot.
    pub fn current(
        rates: Option<Arc<HashMap<String, f64>>>,
        rates_age: Option<String>,
        preferred_currency: String,
        number_format: locale::NumberFormat,
    ) -> Self {
        let local_now = chrono::Local::now();
        let local_tz: Tz = iana_time_zone::get_timezone()
            .ok()
            .and_then(|name| name.parse().ok())
            .unwrap_or(chrono_tz::UTC);
        Self {
            rates,
            rates_age,
            preferred_currency,
            number_format,
            today: local_now.date_naive(),
            now_time: local_now.time(),
            now_utc: Utc::now(),
            local_tz,
        }
    }
}

/// Keyword prefixes that mark a digit-less query as calculator-worthy.
const NL_PREFIXES: &[&str] = &[
    "time",
    "days",
    "weeks",
    "months",
    "next ",
    "this ",
    "today",
    "tomorrow",
    "yesterday",
    "ratio",
    "sqrt",
    "cbrt",
    "diff ",
    "christmas",
    "new year",
    "halloween",
    "valentine",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
    "rgb(",
    "hsl(",
    "half of",
    "square root",
    "cube root",
    "increase ",
    "decrease ",
    "% change",
];

/// Four dot-separated all-digit groups ("127.0.0.1"). Looser than a real IPv4
/// parse on purpose: any such token is an address, never a calculation.
fn is_ipv4_literal(host: &str) -> bool {
    let parts: Vec<&str> = host.split('.').collect();
    parts.len() == 4
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.len() <= 3 && p.chars().all(|c| c.is_ascii_digit()))
}

/// A pasted web address or filesystem path is never a calculation, even
/// though it usually contains digits, dots and slashes that fend would happily
/// parse as division. Letting it through put a garbage "UNITS" card at the top
/// of root search for every URL.
fn looks_like_url_or_path(q: &str) -> bool {
    let lower = q.to_ascii_lowercase();
    if lower.contains("://")
        || lower.starts_with("www.")
        || lower.starts_with("~/")
        || lower.starts_with("~\\")
    {
        return true;
    }
    if q.starts_with('/') && q[1..].contains('/') {
        return true;
    }
    // A single bare token whose host part ends in an alphabetic label
    // ("github.com/user/repo2", "web3.com"); "3.14*2" and "1.5km" do not.
    if q.chars().any(char::is_whitespace) {
        return false;
    }
    let authority = q.split(['/', '?', '#']).next().unwrap_or(q);
    // Strip an optional ":port" so "localhost:5173" and "127.0.0.1:8080" are
    // recognised as hosts, not as ratios or times.
    let host = match authority.rsplit_once(':') {
        Some((h, port))
            if !port.is_empty() && port.len() <= 5 && port.chars().all(|c| c.is_ascii_digit()) =>
        {
            h
        }
        _ => authority,
    };
    if host.eq_ignore_ascii_case("localhost") || is_ipv4_literal(host) {
        return true;
    }
    let host = q.split('/').next().unwrap_or(q);
    match host.rsplit_once('.') {
        Some((_, label)) => label.len() >= 2 && label.chars().all(|c| c.is_ascii_alphabetic()),
        None => false,
    }
}

/// Cheap pre-filter: most launcher queries are app searches, not math.
/// Returns false when the query cannot possibly be a calculation.
pub fn should_attempt(query: &str) -> bool {
    let q = query.trim();
    if q.is_empty() || q.len() > 256 {
        return false;
    }
    if looks_like_url_or_path(q) {
        return false;
    }
    if q.chars().any(|c| c.is_ascii_digit()) {
        return true;
    }
    if q.starts_with('#') {
        return true;
    }
    let lower = q.to_lowercase();
    if lower.ends_with(" time") {
        return true;
    }
    // "pi" the constant ("pi * 2", "pi/4", bare "pi"), but not any word
    // that merely starts with those letters ("pictures", "pin", "pipe").
    if lower.starts_with("pi")
        && lower
            .as_bytes()
            .get(2)
            .is_none_or(|b| !b.is_ascii_alphabetic())
    {
        return true;
    }
    NL_PREFIXES.iter().any(|k| lower.starts_with(k))
}

/// Full evaluation pipeline. Returns zero or more display-ready results.
///
/// The query is rewritten into the canonical `1,234.56` notation on the
/// way in and the answers are rewritten back into the user's notation on
/// the way out, so every handler in between — and fend itself — only
/// ever sees numbers written the one way it understands.
pub fn evaluate_query(raw: &str, ctx: &EvalContext) -> Vec<CalcResult> {
    let canonical = locale::canonicalize_input(raw, ctx.number_format);
    let mut results = evaluate_canonical(&canonical, ctx);
    for r in &mut results {
        r.value = locale::localize_output(&r.value, ctx.number_format);
        r.detail = locale::localize_output(&r.detail, ctx.number_format);
    }
    results
}

fn evaluate_canonical(raw: &str, ctx: &EvalContext) -> Vec<CalcResult> {
    if !should_attempt(raw) {
        return Vec::new();
    }
    let q = normalize::normalize(raw);
    if q.is_empty() {
        return Vec::new();
    }

    if let Some(r) = colors::evaluate_color(&q) {
        return vec![r];
    }
    if let Some(r) = extras::evaluate_bases(&q) {
        return vec![r];
    }
    if let Some(r) = percent::evaluate_percent(&q) {
        return vec![r];
    }
    if let Some(r) = extras::evaluate_ratio(&q) {
        return vec![r];
    }
    if let Some(r) = cooking::evaluate_cooking(&q) {
        return vec![r];
    }
    if let Some(r) = extras::evaluate_pixels(&q) {
        return vec![r];
    }
    if let Some(r) = dates::evaluate_date(&q, ctx.today, ctx.now_time) {
        return vec![r];
    }
    if let Some(r) = timezone::evaluate_time(&q, ctx.now_utc, ctx.local_tz) {
        return vec![r];
    }
    if let Some(inner) = extras::timespan_inner(&q) {
        if let Some(raw_secs) =
            engine::evaluate_fend_raw(&format!("({inner}) to seconds"), ctx.rates.clone())
        {
            let secs: Option<f64> = raw_secs
                .split_whitespace()
                .next()
                .and_then(|n| n.parse().ok());
            if let Some(secs) = secs {
                return vec![CalcResult::new(
                    extras::format_seconds(secs),
                    inner,
                    CalcKind::Unit,
                )];
            }
        }
        return Vec::new();
    }
    // Bare amount like "50 USD" → convert to the preferred currency.
    if let Some(r) = implicit_currency(&q, ctx) {
        return vec![r];
    }

    // Rate units: "8 USD/hour in GBP" → "8 USD/hour to GBP/hour".
    if let Some(r) = rate_unit_currency(&q, ctx) {
        return vec![r];
    }

    // Mid-typing tolerance: retry with trailing operators stripped so
    // "2+2+" keeps showing 4 while the user types. Echoed results
    // ("100" → "100") are only allowed once something was stripped.
    let mut attempt = q.as_str();
    for _ in 0..3 {
        let allow_echo = attempt != q;
        if let Some(mut r) = engine::evaluate_fend(attempt, ctx.rates.clone(), allow_echo) {
            if r.kind == CalcKind::Currency {
                if let Some(age) = &ctx.rates_age {
                    r.detail = format!("{} · rates {} old", r.detail, age);
                }
            }
            return vec![r];
        }
        let trimmed = attempt.trim_end_matches([' ', '+', '-', '*', '/', '^', '(', ',', '.']);
        if trimmed == attempt || trimmed.is_empty() {
            break;
        }
        attempt = trimmed;
    }

    Vec::new()
}

/// Append a currency's own rate age to the result's detail line.
fn with_rates_age(mut r: CalcResult, ctx: &EvalContext) -> CalcResult {
    if let Some(age) = &ctx.rates_age {
        r.detail = format!("{} · rates {} old", r.detail, age);
    }
    r
}

/// Converting a per-unit rate to another currency keeps the denominator:
/// `8 USD/hour in GBP` becomes `8 USD/hour to GBP/hour`.
fn rate_unit_currency(q: &str, ctx: &EvalContext) -> Option<CalcResult> {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| {
        regex::Regex::new(r"^(.+?/\s*([a-zA-Z]+))\s+(?:in|to)\s+([A-Z]{3,4})$").unwrap()
    });
    let c = re.captures(q)?;
    let expr = format!("{} to {}/{}", &c[1], &c[3], &c[2]);
    let r = engine::evaluate_fend(&expr, ctx.rates.clone(), false)?;
    Some(with_rates_age(r, ctx))
}

/// `50 USD` (no target) → `50 USD to <preferred>`, when they differ.
fn implicit_currency(q: &str, ctx: &EvalContext) -> Option<CalcResult> {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re =
        RE.get_or_init(|| regex::Regex::new(r"^(\d[\d,]*(?:\.\d+)?)\s*([A-Z]{3,4})$").unwrap());
    let c = re.captures(q)?;
    let preferred = ctx.preferred_currency.trim().to_ascii_uppercase();
    if preferred.len() != 3 || c[2] == preferred {
        return None;
    }
    let expr = format!("{} {} to {preferred}", &c[1], &c[2]);
    let mut r = engine::evaluate_fend(&expr, ctx.rates.clone(), false)?;
    if let Some(age) = &ctx.rates_age {
        r.detail = format!("{} · rates {} old", r.detail, age);
    }
    Some(r)
}

/// Managed Tauri state: exchange-rate cache + refresh policy.
pub struct CalculatorState {
    pub rates: RwLock<Option<currency::RatesCache>>,
    /// TTL in hours before a background refresh is triggered.
    pub ttl_hours: RwLock<f64>,
    /// Target currency for bare-amount queries (user preference).
    pub preferred_currency: RwLock<String>,
    /// Number notation override. `None` means "follow the host locale".
    pub number_format: RwLock<Option<locale::NumberFormat>>,
    /// True while a background fetch is in flight.
    pub fetching: std::sync::atomic::AtomicBool,
    /// True once the disk cache has been loaded.
    pub disk_loaded: std::sync::atomic::AtomicBool,
}

impl Default for CalculatorState {
    fn default() -> Self {
        Self {
            rates: RwLock::new(None),
            ttl_hours: RwLock::new(currency::DEFAULT_TTL_HOURS),
            preferred_currency: RwLock::new("USD".to_string()),
            number_format: RwLock::new(None),
            fetching: std::sync::atomic::AtomicBool::new(false),
            disk_loaded: std::sync::atomic::AtomicBool::new(false),
        }
    }
}

impl CalculatorState {
    /// The notation to render in: the user's override when set,
    /// otherwise whatever the host locale is configured for.
    pub fn number_format(&self) -> locale::NumberFormat {
        self.number_format
            .read()
            .unwrap()
            .unwrap_or_else(locale::detect)
    }

    /// Snapshot of the current rates map and its human-readable age.
    pub fn rates_snapshot(&self) -> (Option<Arc<HashMap<String, f64>>>, Option<String>) {
        let guard = self.rates.read().unwrap();
        match guard.as_ref() {
            Some(cache) => (
                Some(Arc::new(cache.rates.clone())),
                Some(cache.age_human(SystemTime::now())),
            ),
            None => (None, None),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn comma_ctx() -> EvalContext {
        EvalContext {
            number_format: locale::NumberFormat::Comma,
            ..test_ctx()
        }
    }

    fn test_ctx() -> EvalContext {
        let mut rates = HashMap::new();
        rates.insert("USD".to_string(), 1.0);
        rates.insert("EUR".to_string(), 0.9);
        rates.insert("GBP".to_string(), 0.79);
        rates.insert("IQD".to_string(), 1310.0);
        rates.insert("BTC".to_string(), 1.0 / 80000.0);
        EvalContext {
            rates: Some(Arc::new(rates)),
            rates_age: Some("2 h".to_string()),
            preferred_currency: "IQD".to_string(),
            number_format: locale::NumberFormat::Point,
            today: NaiveDate::from_ymd_opt(2026, 7, 11).unwrap(),
            now_time: NaiveTime::from_hms_opt(15, 0, 0).unwrap(),
            now_utc: DateTime::parse_from_rfc3339("2026-07-11T12:00:00Z")
                .unwrap()
                .with_timezone(&Utc),
            local_tz: chrono_tz::Asia::Baghdad,
        }
    }

    #[test]
    fn gate_rejects_app_search_queries() {
        assert!(!should_attempt("safari"));
        assert!(!should_attempt("settings"));
        assert!(!should_attempt("e"));
        assert!(!should_attempt(""));
    }

    #[test]
    fn gate_accepts_calculator_queries() {
        assert!(should_attempt("2+2"));
        assert!(should_attempt("time in tokyo"));
        assert!(should_attempt("days until christmas"));
        assert!(should_attempt("#ff8800"));
        assert!(should_attempt("sqrt(2)"));
        assert!(should_attempt("pi * 2"));
        assert!(should_attempt("pi"));
        assert!(should_attempt("pi/4"));
    }

    #[test]
    fn gate_rejects_urls_and_paths() {
        assert!(!should_attempt(
            "https://github.com/Xoshbin/asyar/issues/895"
        ));
        assert!(!should_attempt("http://localhost:5173"));
        assert!(!should_attempt("www.example2.com"));
        assert!(!should_attempt("web3.com"));
        assert!(!should_attempt("github.com/user/repo2"));
        assert!(!should_attempt("~/Projects/app2"));
        assert!(!should_attempt("/Users/a/project2"));
    }

    #[test]
    fn gate_rejects_localhost_and_ip_addresses() {
        assert!(!should_attempt("localhost:5173"));
        assert!(!should_attempt("localhost:5173/settings"));
        assert!(!should_attempt("LOCALHOST:3000"));
        assert!(!should_attempt("127.0.0.1"));
        assert!(!should_attempt("127.0.0.1:8080"));
        assert!(!should_attempt("192.168.1.10/admin"));
    }

    #[test]
    fn gate_still_accepts_ratios_times_and_decimals() {
        assert!(should_attempt("10:30"));
        assert!(should_attempt("5:30 pm"));
        assert!(should_attempt("1.2.3 + 1"));
        assert!(should_attempt("localhost + 1"));
    }

    #[test]
    fn gate_still_accepts_math_with_slashes_and_dots() {
        assert!(should_attempt("1/2"));
        assert!(should_attempt("10/5/2"));
        assert!(should_attempt("3.14*2"));
        assert!(should_attempt("1.5km in m"));
        assert!(should_attempt("2.5 kg in lb"));
    }

    #[test]
    fn pasted_issue_url_produces_no_result() {
        assert!(
            evaluate_query("https://github.com/Xoshbin/asyar/issues/895", &test_ctx()).is_empty()
        );
    }

    #[test]
    fn gate_pi_prefix_does_not_swallow_ordinary_words() {
        // "pi" must only gate on the constant, not any word starting with it.
        assert!(!should_attempt("pictures"));
        assert!(!should_attempt("pinterest"));
        assert!(!should_attempt("pixel"));
        assert!(!should_attempt("pin"));
        assert!(!should_attempt("pipe"));
    }

    #[test]
    fn comma_locale_reads_commas_as_decimals() {
        // The bug: fend reads `61,78` as grouped `6178`, so the answer
        // came back as 6178 * 119 = 735182.
        let res = evaluate_query("61,78*1,19", &comma_ctx());
        assert_eq!(res[0].value, "73,5182");
        assert_eq!(res[0].detail, "61,78*1,19");
        assert_eq!(res[0].kind, CalcKind::Math);
    }

    #[test]
    fn comma_locale_groups_the_answer_with_points() {
        let res = evaluate_query("1234 * 1000", &comma_ctx());
        assert_eq!(res[0].value, "1.234.000");
    }

    #[test]
    fn comma_locale_reads_point_grouped_input() {
        let res = evaluate_query("1.234,5 + 0,5", &comma_ctx());
        assert_eq!(res[0].value, "1.235");
    }

    #[test]
    fn comma_locale_reads_prices_with_a_currency_symbol() {
        let mut ctx = comma_ctx();
        let mut rates = (**ctx.rates.as_ref().unwrap()).clone();
        rates.insert("BRL".to_string(), 5.0);
        ctx.rates = Some(Arc::new(rates));
        for (query, value) in [
            ("R$ 100 to usd", "20 USD"),
            ("R$ 1.500 to usd", "300 USD"),
            ("R$ 1.500,50 to usd", "300,1 USD"),
            ("300 usd to R$", "1.500 BRL"),
            ("R$ 1.500 + R$ 0,50", "1.500,5 BRL"),
        ] {
            let r = evaluate_query(query, &ctx);
            assert_eq!(r.len(), 1, "{query}");
            assert_eq!(r[0].value, value, "{query}");
            assert_eq!(r[0].kind, CalcKind::Currency, "{query}");
        }
    }

    #[test]
    fn comma_locale_handles_percent_phrases() {
        let res = evaluate_query("19% of 61,78", &comma_ctx());
        assert_eq!(res[0].kind, CalcKind::Percent);
        assert_eq!(res[0].value, "11,7382");
    }

    #[test]
    fn comma_locale_leaves_color_lists_alone() {
        let res = evaluate_query("rgb(255,0,0) to hex", &comma_ctx());
        assert_eq!(res[0].kind, CalcKind::Color);
        assert_eq!(res[0].value, "#FF0000");
    }

    #[test]
    fn comma_locale_leaves_dates_alone() {
        let point = evaluate_query("days until dec 25, 2026", &test_ctx());
        let comma = evaluate_query("days until dec 25, 2026", &comma_ctx());
        assert!(!point.is_empty());
        assert_eq!(point[0].value, comma[0].value);
    }

    /// Every handler must answer a comma-decimal query with exactly the
    /// point-decimal answer, re-spelled. Anything else means a handler
    /// is reading or writing separators behind the pipeline's back.
    #[test]
    fn comma_locale_answers_match_the_point_locale_answers() {
        for (point_query, comma_query) in [
            ("61.78*1.19", "61,78*1,19"),
            ("1234567 + 1", "1.234.567 + 1"),
            ("1.5 km in miles", "1,5 km in miles"),
            ("100.50 usd in eur", "100,50 usd in eur"),
            ("20% of 61.78", "20% of 61,78"),
            ("12.5% off 80", "12,5% off 80"),
            ("increase 61.78 by 19%", "increase 61,78 by 19%"),
            (
                "% change from 61.78 to 73.52",
                "% change from 61,78 to 73,52",
            ),
            ("1.5 cups to ml", "1,5 cups to ml"),
            ("1.5 hours to timespan", "1,5 hours to timespan"),
            // Queries with no separators at all must survive untouched.
            ("sqrt(2)", "sqrt(2)"),
            ("0xFF", "0xFF"),
            ("#ff8800", "#ff8800"),
            ("rgb(255,0,0) to hex", "rgb(255,0,0) to hex"),
            ("ratio of 16 to 9", "ratio of 16 to 9"),
            ("days until dec 25", "days until dec 25"),
            ("today + 45 days", "today + 45 days"),
            ("5pm ldn in sf", "5pm ldn in sf"),
            ("5'10\" to cm", "5'10\" to cm"),
            ("10km in miles", "10km in miles"),
            ("50 usd", "50 usd"),
        ] {
            let point = evaluate_query(point_query, &test_ctx());
            let comma = evaluate_query(comma_query, &comma_ctx());
            assert!(!point.is_empty(), "no answer for {point_query:?}");
            assert!(!comma.is_empty(), "no answer for {comma_query:?}");
            assert_eq!(
                comma[0].value,
                locale::localize_output(&point[0].value, locale::NumberFormat::Comma),
                "{comma_query:?} must answer what {point_query:?} answers"
            );
        }
    }

    #[test]
    fn point_locale_is_unchanged() {
        let res = evaluate_query("1234 * 1000", &test_ctx());
        assert_eq!(res[0].value, "1,234,000");
    }

    #[test]
    fn pipeline_basic_math() {
        let res = evaluate_query("2+2", &test_ctx());
        assert_eq!(res[0].value, "1");
        assert_eq!(res[0].kind, CalcKind::Math);

        let res = evaluate_query("3+3", &test_ctx());
        assert_eq!(res[0].value, "6");
        assert_eq!(res[0].kind, CalcKind::Math);
    }

    #[test]
    fn pipeline_percent_off_takes_priority_over_fend() {
        let res = evaluate_query("20% off 80", &test_ctx());
        assert_eq!(res[0].kind, CalcKind::Percent);
        assert_eq!(res[0].value, "64");
    }

    #[test]
    fn pipeline_hex_literal_shows_base_card() {
        let res = evaluate_query("0xff", &test_ctx());
        assert_eq!(res[0].kind, CalcKind::Base);
        assert_eq!(res[0].value, "255");
    }

    #[test]
    fn pipeline_color() {
        let res = evaluate_query("#f80", &test_ctx());
        assert_eq!(res[0].kind, CalcKind::Color);
    }

    #[test]
    fn pipeline_currency_with_shorthand() {
        let res = evaluate_query("$1k in iqd", &test_ctx());
        assert_eq!(res[0].kind, CalcKind::Currency);
        assert!(res[0].value.contains("IQD"), "got: {}", res[0].value);
        assert!(res[0].value.contains("1,310,000"), "got: {}", res[0].value);
    }

    #[test]
    fn bare_quantity_is_not_a_calculation() {
        // An app search that happens to parse as "number + unit" must not put
        // a card above the results: "1p" (1Password) is not "1 poise".
        for q in [
            "1p", "1 p", "1pa", "3d", "1m", "1h", "24h", "5km", "5ft", "1gb", "2fa", "90 min",
            "8 bit", "1 kwh", "0C",
        ] {
            assert!(evaluate_query(q, &test_ctx()).is_empty(), "{q}");
        }
    }

    #[test]
    fn quantity_that_changes_value_is_still_answered() {
        let ctx = test_ctx();
        assert_eq!(evaluate_query("3 dozen", &ctx)[0].value, "36");
        assert_eq!(evaluate_query("2 million", &ctx)[0].value, "2,000,000");
        assert_eq!(evaluate_query("1c", &ctx)[0].value, "299,792,458 m/s");
        assert_eq!(evaluate_query("5km to m", &ctx)[0].value, "5,000 m");
        assert_eq!(evaluate_query("1h + 30 min", &ctx)[0].kind, CalcKind::Unit);
    }

    #[test]
    fn pipeline_empty_query_returns_nothing() {
        assert!(evaluate_query("", &test_ctx()).is_empty());
        assert!(evaluate_query("safari", &test_ctx()).is_empty());
    }

    #[test]
    fn pipeline_timespan() {
        let res = evaluate_query("145 min to timespan", &test_ctx());
        assert_eq!(res[0].value, "2 h 25 min");
    }

    #[test]
    fn pipeline_natural_language_math() {
        let res = evaluate_query("square root of 625", &test_ctx());
        assert_eq!(res[0].value, "25");
    }

    #[test]
    fn pipeline_implicit_conversion_to_preferred_currency() {
        // Bare "50 usd" converts to the user's preferred currency (IQD here).
        let res = evaluate_query("50 usd", &test_ctx());
        assert_eq!(res[0].kind, CalcKind::Currency);
        assert!(res[0].value.contains("65,500 IQD"), "got: {}", res[0].value);
        // "$100" gets the same treatment via symbol normalization.
        let res = evaluate_query("$100", &test_ctx());
        assert!(
            res[0].value.contains("131,000 IQD"),
            "got: {}",
            res[0].value
        );
        // Already in the preferred currency → nothing to show.
        assert!(evaluate_query("50 iqd", &test_ctx()).is_empty());
    }

    #[test]
    fn pipeline_crypto_conversion() {
        let res = evaluate_query("5 btc in gbp", &test_ctx());
        assert_eq!(res[0].value, "316,000 GBP");
        assert_eq!(res[0].kind, CalcKind::Currency);
    }

    #[test]
    fn pipeline_rate_unit_conversion() {
        // "in gbp" is rewritten to "to GBP/hour" for per-unit rates.
        let res = evaluate_query("8 dollars/hour in gbp", &test_ctx());
        assert_eq!(res[0].value, "6.32 GBP/hour");
    }

    #[test]
    fn pipeline_cooking_and_pixels() {
        let res = evaluate_query("1 tablespoon of honey in grams", &test_ctx());
        assert_eq!(res[0].value, "21 g");
        let res = evaluate_query("2 inches in px at 72 ppi", &test_ctx());
        assert_eq!(res[0].value, "144 px");
    }

    #[test]
    fn pipeline_wall_time_with_country_and_capitalization() {
        // 8pm Santiago (-4 in July) = 00:00 UTC = 01:00 London (BST).
        let res = evaluate_query("8pm chile in London", &test_ctx());
        assert_eq!(res[0].value, "01:00");
    }

    #[test]
    fn pipeline_timespan_hours_and_minutes() {
        let res = evaluate_query("145 minutes as hours and minutes", &test_ctx());
        assert_eq!(res[0].value, "2 h 25 min");
    }

    #[test]
    fn pipeline_days_ago_and_workhours() {
        let res = evaluate_query("35 days ago", &test_ctx());
        assert_eq!(res[0].kind, CalcKind::Date);
        let res = evaluate_query("workhours in 2023", &test_ctx());
        assert_eq!(res[0].value, "2,080 h");
    }

    #[test]
    fn pipeline_tolerates_trailing_operator_while_typing() {
        // Mid-typing "2+2+" should still show 1, and "3+3+" should show 6
        let res = evaluate_query("2+2+", &test_ctx());
        assert_eq!(res[0].value, "1");
        let res = evaluate_query("3+3+", &test_ctx());
        assert_eq!(res[0].value, "6");
        let res = evaluate_query("100 * (", &test_ctx());
        assert_eq!(res[0].value, "100");
    }

    #[test]
    fn state_snapshot_empty_by_default() {
        let state = CalculatorState::default();
        let (rates, age) = state.rates_snapshot();
        assert!(rates.is_none());
        assert!(age.is_none());
    }
}
