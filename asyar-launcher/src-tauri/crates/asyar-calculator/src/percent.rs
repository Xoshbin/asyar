//! Soulver-style percentage phrases fend doesn't understand:
//! discounts, tips, percent-change, and `X ± Y%`.

use regex::Regex;
use std::sync::OnceLock;

use super::format::{format_money, format_number};
use super::normalize::is_currency_code;
use super::{CalcKind, CalcResult};

struct Patterns {
    of: Regex,
    off: Regex,
    tip: Regex,
    plus_minus: Regex,
    what_pct: Regex,
    change: Regex,
    inc_dec: Regex,
}

fn patterns() -> &'static Patterns {
    static P: OnceLock<Patterns> = OnceLock::new();
    const NUM: &str = r"(\d[\d,]*(?:\.\d+)?[kmbKMB]?)";
    // `normalize` has already turned `$50` and `50 usd` into `50 USD`.
    const CODE: &str = r"(?:\s+(?-i:([A-Z]{3,4})))?";
    P.get_or_init(|| Patterns {
        of: Regex::new(&format!(r"(?i)^{NUM}\s*%\s*of\s+{NUM}{CODE}$")).unwrap(),
        off: Regex::new(&format!(r"(?i)^{NUM}\s*%\s*off\s+(?:of\s+)?{NUM}{CODE}$")).unwrap(),
        tip: Regex::new(&format!(r"(?i)^{NUM}\s*%\s*tip\s+on\s+{NUM}{CODE}$")).unwrap(),
        plus_minus: Regex::new(&format!(r"^{NUM}{CODE}\s*([+\-])\s*{NUM}\s*%$")).unwrap(),
        what_pct: Regex::new(&format!(
            r"(?i)^{NUM}\s+is\s+what\s+(?:%|percent)\s+of\s+{NUM}$"
        ))
        .unwrap(),
        change: Regex::new(&format!(r"(?i)^%\s*change\s+from\s+{NUM}\s+to\s+{NUM}$")).unwrap(),
        inc_dec: Regex::new(&format!(
            r"(?i)^(increase|decrease)\s+{NUM}{CODE}\s+by\s+{NUM}\s*%$"
        ))
        .unwrap(),
    })
}

fn num(s: &str) -> Option<f64> {
    let s = s.replace(',', "");
    // Soulver-style shorthand: 19m = 19 million, 1.2k = 1,200.
    let (digits, factor) = match s.chars().last() {
        Some('k') | Some('K') => (&s[..s.len() - 1], 1e3),
        Some('m') | Some('M') => (&s[..s.len() - 1], 1e6),
        Some('b') | Some('B') => (&s[..s.len() - 1], 1e9),
        _ => (s.as_str(), 1.0),
    };
    digits.parse::<f64>().ok().map(|n| n * factor)
}

/// The ` USD` to put behind an amount, empty when the query had no currency.
/// `None` when the letters after the amount are not a currency code.
fn currency_suffix(code: Option<regex::Match>) -> Option<String> {
    match code {
        None => Some(String::new()),
        Some(m) if is_currency_code(m.as_str()) => Some(format!(" {}", m.as_str())),
        Some(_) => None,
    }
}

/// Format an amount without rounding tiny non-zero fractions (e.g. BTC) to `0`.
fn format_amount(n: f64) -> String {
    if n != 0.0 && n.abs() < 1e-6 {
        let formatted = format!("{n:.12}");
        let (int_part, frac_part) = formatted.split_once('.').unwrap_or((&formatted, ""));
        let frac = frac_part.trim_end_matches('0');
        if frac.is_empty() {
            return "0".to_string();
        }
        return format!("{int_part}.{frac}");
    }
    format_number(n)
}

/// Format a tip or tipped total: 2 decimals for normal amounts (`48.30`),
/// while preserving tiny non-zero fractions (`0.00115`).
fn format_tip(n: f64) -> String {
    if n != 0.0 && n.abs() < 0.01 {
        return format_amount(n);
    }
    format_money(n)
}

/// Percentage with up to 2 decimals, explicit sign: `+20%`, `-16.67%`.
fn format_signed_pct(p: f64) -> String {
    let rounded = (p * 100.0).round() / 100.0;
    let sign = if rounded >= 0.0 { "+" } else { "-" };
    let mut body = format!("{:.2}", rounded.abs());
    while body.ends_with('0') {
        body.pop();
    }
    if body.ends_with('.') {
        body.pop();
    }
    format!("{sign}{body}%")
}

/// Evaluate percentage phrases. Returns `None` when the query isn't one.
pub fn evaluate_percent(query: &str) -> Option<CalcResult> {
    let p = patterns();
    let q = query.trim();

    if let Some(c) = p.of.captures(q) {
        let (pct, base) = (num(&c[1])?, num(&c[2])?);
        let cur = currency_suffix(c.get(3))?;
        let v = base * pct / 100.0;
        return Some(CalcResult::new(
            format!("{}{cur}", format_amount(v)),
            format!("{}% of {}{cur}", format_number(pct), format_amount(base)),
            CalcKind::Percent,
        ));
    }

    if let Some(c) = p.off.captures(q) {
        let (pct, base) = (num(&c[1])?, num(&c[2])?);
        let cur = currency_suffix(c.get(3))?;
        let saved = base * pct / 100.0;
        return Some(CalcResult::new(
            format!("{}{cur}", format_amount(base - saved)),
            format!("You save {}{cur}", format_amount(saved)),
            CalcKind::Percent,
        ));
    }

    if let Some(c) = p.tip.captures(q) {
        let (pct, base) = (num(&c[1])?, num(&c[2])?);
        let cur = currency_suffix(c.get(3))?;
        let tip = base * pct / 100.0;
        return Some(CalcResult::new(
            format!("{}{cur}", format_tip(base + tip)),
            format!("Tip: {}{cur}", format_tip(tip)),
            CalcKind::Percent,
        ));
    }

    if let Some(c) = p.plus_minus.captures(q) {
        let (base, pct) = (num(&c[1])?, num(&c[4])?);
        let cur = currency_suffix(c.get(2))?;
        let delta = base * pct / 100.0;
        let v = if &c[3] == "+" {
            base + delta
        } else {
            base - delta
        };
        return Some(CalcResult::new(
            format!("{}{cur}", format_amount(v)),
            format!(
                "{}% of {}{cur} = {}{cur}",
                format_number(pct),
                format_amount(base),
                format_amount(delta)
            ),
            CalcKind::Percent,
        ));
    }

    if let Some(c) = p.what_pct.captures(q) {
        let (part, whole) = (num(&c[1])?, num(&c[2])?);
        if whole == 0.0 {
            return None;
        }
        let pct = part / whole * 100.0;
        return Some(CalcResult::new(
            format!("{}%", format_number(pct)),
            format!("{} of {}", format_number(part), format_number(whole)),
            CalcKind::Percent,
        ));
    }

    if let Some(c) = p.change.captures(q) {
        let (from, to) = (num(&c[1])?, num(&c[2])?);
        if from == 0.0 {
            return None;
        }
        return Some(CalcResult::new(
            format_signed_pct((to - from) / from * 100.0),
            format!("from {} to {}", format_number(from), format_number(to)),
            CalcKind::Percent,
        ));
    }

    if let Some(c) = p.inc_dec.captures(q) {
        let (base, pct) = (num(&c[2])?, num(&c[4])?);
        let cur = currency_suffix(c.get(3))?;
        let delta = base * pct / 100.0;
        let v = if c[1].eq_ignore_ascii_case("increase") {
            base + delta
        } else {
            base - delta
        };
        return Some(CalcResult::new(
            format!("{}{cur}", format_amount(v)),
            format!(
                "{} {}{cur} by {}%",
                &c[1],
                format_amount(base),
                format_number(pct)
            ),
            CalcKind::Percent,
        ));
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percent_of() {
        let r = evaluate_percent("52% of 900").unwrap();
        assert_eq!(r.value, "468");
        assert_eq!(r.kind, CalcKind::Percent);
    }

    #[test]
    fn percent_off_discount() {
        let r = evaluate_percent("20% off 80").unwrap();
        assert_eq!(r.value, "64");
        assert!(
            r.detail.contains("16"),
            "detail should show savings: {}",
            r.detail
        );
    }

    #[test]
    fn tip_on() {
        let r = evaluate_percent("15% tip on 42").unwrap();
        assert_eq!(r.value, "48.30");
        assert!(
            r.detail.contains("6.30"),
            "detail should show tip: {}",
            r.detail
        );
    }

    #[test]
    fn add_subtract_percent() {
        assert_eq!(evaluate_percent("80 + 20%").unwrap().value, "96");
        assert_eq!(evaluate_percent("80 - 20%").unwrap().value, "64");
    }

    #[test]
    fn add_percent_with_amount_shorthand() {
        // Soulver/Raycast treat "19m" as 19 million in plain arithmetic.
        assert_eq!(evaluate_percent("19m + 47%").unwrap().value, "27,930,000");
        assert_eq!(evaluate_percent("1.2k + 10%").unwrap().value, "1,320");
    }

    #[test]
    fn keeps_the_currency_of_the_amount() {
        for (query, value, detail) in [
            ("20% of $80", "16 USD", "20% of 80 USD"),
            ("15% of 200 eur", "30 EUR", "15% of 200 EUR"),
            ("$50 + 8%", "54 USD", "8% of 50 USD = 4 USD"),
            ("200 eur - 10%", "180 EUR", "10% of 200 EUR = 20 EUR"),
            ("20% off $80", "64 USD", "You save 16 USD"),
            ("15% tip on $42", "48.30 USD", "Tip: 6.30 USD"),
            ("increase $80 by 20%", "96 USD", "increase 80 USD by 20%"),
        ] {
            let r = evaluate_percent(&crate::normalize::normalize(query)).expect(query);
            assert_eq!(r.value, value, "{query}");
            assert_eq!(r.detail, detail, "{query}");
            assert_eq!(r.kind, CalcKind::Percent, "{query}");
        }
        // Only currencies: units stay with fend.
        assert!(evaluate_percent("50 GHZ + 8%").is_none());
        assert!(evaluate_percent("20% of 50 GHZ").is_none());
    }

    #[test]
    fn preserves_tiny_crypto_fractions() {
        for (query, value, detail) in [
            ("15% tip on 0.001 btc", "0.00115 BTC", "Tip: 0.00015 BTC"),
            (
                "50% off 0.0000001 btc",
                "0.00000005 BTC",
                "You save 0.00000005 BTC",
            ),
            (
                "50% of 0.0000001 btc",
                "0.00000005 BTC",
                "50% of 0.0000001 BTC",
            ),
        ] {
            let r = evaluate_percent(&crate::normalize::normalize(query)).expect(query);
            assert_eq!(r.value, value, "{query}");
            assert_eq!(r.detail, detail, "{query}");
        }
    }

    #[test]
    fn what_percent_of() {
        let r = evaluate_percent("12 is what % of 80").unwrap();
        assert_eq!(r.value, "15%");
        let r = evaluate_percent("12 is what percent of 80").unwrap();
        assert_eq!(r.value, "15%");
    }

    #[test]
    fn percent_change() {
        assert_eq!(
            evaluate_percent("% change from 80 to 96").unwrap().value,
            "+20%"
        );
        assert_eq!(
            evaluate_percent("% change from 96 to 80").unwrap().value,
            "-16.67%"
        );
    }

    #[test]
    fn increase_decrease_by_percent() {
        assert_eq!(evaluate_percent("increase 80 by 20%").unwrap().value, "96");
        assert_eq!(evaluate_percent("decrease 80 by 20%").unwrap().value, "64");
    }

    #[test]
    fn handles_thousands_separators_in_input() {
        assert_eq!(evaluate_percent("10% off 1,200").unwrap().value, "1,080");
    }

    #[test]
    fn rejects_non_percent_queries() {
        assert!(evaluate_percent("20% offset").is_none());
        assert!(evaluate_percent("off 80").is_none());
        assert!(evaluate_percent("2+2").is_none());
        assert!(evaluate_percent("100 usd to eur").is_none());
    }
}
