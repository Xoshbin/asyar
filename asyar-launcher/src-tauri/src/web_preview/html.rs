//! HTML preparation, sanitization, metadata extraction, and SPA detection
//! for `asyar-preview://` documents.

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreparedHtml {
    pub html: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub is_likely_spa: bool,
}

const MIN_SPA_TEXT_CHARS: usize = 80;

/// Strips `<script>`, `<meta http-equiv="Content-Security-Policy|refresh">`,
/// injects `<base>` when `base_url` is provided, and extracts basic metadata
/// plus an empty-SPA-shell heuristic.
pub fn prepare_html(raw: &str, base_url: Option<&str>) -> PreparedHtml {
    let title = extract_title(raw);
    let description = extract_description(raw);
    let has_scripts = contains_tag_ci(raw, "<script");
    let is_likely_spa = detect_likely_spa(raw, has_scripts);

    let without_scripts = strip_tag_block(raw, "script");
    let without_meta = strip_dangerous_meta_tags(&without_scripts);
    let without_base = strip_base_tags(&without_meta);
    let html = inject_head_tags(&without_base, base_url);

    PreparedHtml {
        html,
        title,
        description,
        is_likely_spa,
    }
}

fn contains_tag_ci(haystack: &str, needle_lower: &str) -> bool {
    let lower = haystack.to_ascii_lowercase();
    lower.contains(needle_lower)
}

/// Removes all `<tag ...>...</tag>` (and self-closing `<tag .../>` for script)
/// blocks (case-insensitive), ignoring HTML comments and `<textarea>` raw text.
fn strip_tag_block(input: &str, tag_name: &str) -> String {
    let open_pat = format!("<{tag_name}");
    let close_pat = format!("</{tag_name}");
    let lower = input.to_ascii_lowercase();
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0;

    while cursor < input.len() {
        // Preserve HTML comments verbatim so `<script>` inside a comment doesn't eat the rest of the page.
        if lower[cursor..].starts_with("<!--") {
            if let Some(rel_end) = lower[cursor + 4..].find("-->") {
                let end = cursor + 4 + rel_end + 3;
                out.push_str(&input[cursor..end]);
                cursor = end;
                continue;
            }
            out.push_str(&input[cursor..]);
            break;
        }

        // Preserve <textarea>...</textarea> raw text verbatim when stripping <script>.
        if tag_name.eq_ignore_ascii_case("script")
            && starts_with_tag_ci(&lower[cursor..], "<textarea")
        {
            if let Some(rel_end) = lower[cursor..].find("</textarea>") {
                let end = cursor + rel_end + "</textarea>".len();
                out.push_str(&input[cursor..end]);
                cursor = end;
                continue;
            }
            out.push_str(&input[cursor..]);
            break;
        }

        if starts_with_tag_ci(&lower[cursor..], &open_pat) {
            if let Some(rel_gt) = lower[cursor..].find('>') {
                let tag_end = cursor + rel_gt;
                // Self-closing XHTML tag (e.g. `<script src="app.js"/>`).
                if tag_end > cursor && input.as_bytes()[tag_end - 1] == b'/' {
                    cursor = tag_end + 1;
                    continue;
                }
            }

            if let Some(rel_close) = lower[cursor..].find(&close_pat) {
                let close_start = cursor + rel_close;
                if let Some(rel_gt) = lower[close_start..].find('>') {
                    cursor = close_start + rel_gt + 1;
                    continue;
                }
            }
            // Unclosed <script> tail: drop the remainder.
            break;
        }

        // Advance to next `<` to avoid scanning char-by-char.
        if let Some(rel_lt) = lower[cursor + 1..].find('<') {
            let next = cursor + 1 + rel_lt;
            out.push_str(&input[cursor..next]);
            cursor = next;
        } else {
            out.push_str(&input[cursor..]);
            break;
        }
    }

    out
}

fn starts_with_tag_ci(slice_lower: &str, open_pat: &str) -> bool {
    if !slice_lower.starts_with(open_pat) {
        return false;
    }
    let after = slice_lower.as_bytes().get(open_pat.len()).copied();
    matches!(after, Some(b' ' | b'\t' | b'\n' | b'\r' | b'>' | b'/'))
}

fn strip_base_tags(input: &str) -> String {
    strip_void_tags_matching(input, "<base", |_| true)
}

fn strip_dangerous_meta_tags(input: &str) -> String {
    strip_void_tags_matching(input, "<meta", |tag_lower| {
        if !tag_lower.contains("http-equiv") {
            return false;
        }
        tag_lower.contains("content-security-policy") || tag_lower.contains("refresh")
    })
}

fn strip_void_tags_matching<F>(input: &str, open_pat: &str, predicate: F) -> String
where
    F: Fn(&str) -> bool,
{
    let lower = input.to_ascii_lowercase();
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0;

    while let Some(rel_start) = lower[cursor..].find(open_pat) {
        let start = cursor + rel_start;
        let after = lower.as_bytes().get(start + open_pat.len()).copied();
        if !matches!(after, Some(b' ' | b'\t' | b'\n' | b'\r' | b'>' | b'/')) {
            let next = start + open_pat.len();
            out.push_str(&input[cursor..next]);
            cursor = next;
            continue;
        }

        let Some(rel_gt) = lower[start..].find('>') else {
            out.push_str(&input[cursor..]);
            return out;
        };
        let end = start + rel_gt + 1;
        out.push_str(&input[cursor..start]);

        if !predicate(&lower[start..end]) {
            out.push_str(&input[start..end]);
        }
        cursor = end;
    }

    if cursor < input.len() {
        out.push_str(&input[cursor..]);
    }
    out
}

fn escape_attr(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn inject_head_tags(input: &str, base_url: Option<&str>) -> String {
    let lower = input.to_ascii_lowercase();
    let needs_charset = !lower.contains("charset");
    let mut snippet = String::new();
    if needs_charset {
        snippet.push_str(r#"<meta charset="utf-8">"#);
    }
    if let Some(base) = base_url.filter(|b| !b.is_empty()) {
        snippet.push_str(&format!(
            r#"<base href="{}" target="_blank">"#,
            escape_attr(base)
        ));
    }
    if snippet.is_empty() {
        return input.to_string();
    }

    if let Some(insert_at) = find_head_insert_pos(&lower) {
        let mut out = String::with_capacity(input.len() + snippet.len());
        out.push_str(&input[..insert_at]);
        out.push_str(&snippet);
        out.push_str(&input[insert_at..]);
        return out;
    }

    format!("<head>{snippet}</head>{input}")
}

/// Finds the byte offset immediately after the opening `<head...>` tag while
/// skipping HTML comments like `<!-- <head> -->`.
fn find_head_insert_pos(lower: &str) -> Option<usize> {
    let mut cursor = 0;
    while cursor < lower.len() {
        if lower[cursor..].starts_with("<!--") {
            let rel_end = lower[cursor + 4..].find("-->")?;
            cursor = cursor + 4 + rel_end + 3;
            continue;
        }
        if starts_with_tag_ci(&lower[cursor..], "<head") {
            let rel_gt = lower[cursor..].find('>')?;
            return Some(cursor + rel_gt + 1);
        }
        if let Some(rel_lt) = lower[cursor + 1..].find('<') {
            cursor = cursor + 1 + rel_lt;
        } else {
            break;
        }
    }
    None
}

fn extract_title(raw: &str) -> Option<String> {
    let lower = raw.to_ascii_lowercase();
    if let Some(start) = lower.find("<title") {
        if let Some(rel_gt) = lower[start..].find('>') {
            let content_start = start + rel_gt + 1;
            if let Some(rel_end) = lower[content_start..].find("</title>") {
                let text =
                    collapse_ws(strip_all_tags(&raw[content_start..content_start + rel_end]));
                if !text.is_empty() {
                    return Some(text);
                }
            }
        }
    }
    extract_meta_content(raw, "property", "og:title")
        .or_else(|| extract_meta_content(raw, "name", "twitter:title"))
}

fn extract_description(raw: &str) -> Option<String> {
    extract_meta_content(raw, "name", "description")
        .or_else(|| extract_meta_content(raw, "property", "og:description"))
        .or_else(|| extract_meta_content(raw, "name", "twitter:description"))
}

fn extract_meta_content(raw: &str, attr_key: &str, attr_val: &str) -> Option<String> {
    let lower = raw.to_ascii_lowercase();
    let mut cursor = 0;
    while let Some(rel_start) = lower[cursor..].find("<meta") {
        let start = cursor + rel_start;
        let Some(rel_gt) = lower[start..].find('>') else {
            break;
        };
        let end = start + rel_gt + 1;
        let tag = &raw[start..end];
        if let Some(found_key) = get_attr_value(tag, attr_key) {
            if found_key.eq_ignore_ascii_case(attr_val) {
                if let Some(content) = get_attr_value(tag, "content") {
                    let cleaned = collapse_ws(content);
                    if !cleaned.is_empty() {
                        return Some(cleaned);
                    }
                }
            }
        }
        cursor = end;
    }
    None
}

fn get_attr_value<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let lower = tag.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let name_bytes = name.as_bytes();
    let mut i = 0;
    while i + name_bytes.len() < bytes.len() {
        if bytes[i..].starts_with(name_bytes) && (i == 0 || bytes[i - 1].is_ascii_whitespace()) {
            let mut j = i + name_bytes.len();
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j < bytes.len() && bytes[j] == b'=' {
                j += 1;
                while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                    j += 1;
                }
                if j < bytes.len() && (bytes[j] == b'"' || bytes[j] == b'\'') {
                    let quote = bytes[j];
                    let val_start = j + 1;
                    if let Some(rel_end) = bytes[val_start..].iter().position(|&b| b == quote) {
                        return Some(&tag[val_start..val_start + rel_end]);
                    }
                } else {
                    let val_start = j;
                    while j < bytes.len() && !bytes[j].is_ascii_whitespace() && bytes[j] != b'>' {
                        j += 1;
                    }
                    return Some(&tag[val_start..j]);
                }
            }
        }
        i += 1;
    }
    None
}

fn detect_likely_spa(raw: &str, has_scripts: bool) -> bool {
    if !has_scripts {
        return false;
    }
    let lower = raw.to_ascii_lowercase();
    let body_slice = if let Some(body_pos) = lower.find("<body") {
        if let Some(rel_gt) = lower[body_pos..].find('>') {
            &raw[body_pos + rel_gt + 1..]
        } else {
            raw
        }
    } else {
        raw
    };

    let stripped = strip_tag_block(
        &strip_tag_block(
            &strip_tag_block(&strip_tag_block(body_slice, "script"), "style"),
            "noscript",
        ),
        "template",
    );
    let visible = collapse_ws(strip_all_tags(&stripped));
    visible.chars().count() < MIN_SPA_TEXT_CHARS
}

fn strip_all_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                out.push(' ');
            }
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

fn collapse_ws(input: impl AsRef<str>) -> String {
    input
        .as_ref()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn injects_base_tag_after_head_and_replaces_existing_base() {
        let raw = r#"<html><head><base href="https://old.example/"><title>Docs</title></head><body><p>Hello world</p></body></html>"#;
        let prepared = prepare_html(raw, Some("https://example.com/docs/page"));
        assert!(!prepared.html.contains("https://old.example/"));
        assert!(prepared
            .html
            .contains(r#"<base href="https://example.com/docs/page" target="_blank">"#));
        let base_pos = prepared.html.find("<base ").unwrap();
        let head_end = prepared.html.find("</head>").unwrap();
        assert!(base_pos < head_end);
    }

    #[test]
    fn strips_scripts_case_insensitive_and_unclosed() {
        let raw = r#"<html><head><SCRIPT src="https://evil.com/x.js"></SCRIPT></head><body><p>Safe</p><script>alert(1)"#;
        let prepared = prepare_html(raw, None);
        assert!(!prepared.html.to_ascii_lowercase().contains("<script"));
        assert!(!prepared.html.contains("alert(1)"));
        assert!(prepared.html.contains("<p>Safe</p>"));
    }

    #[test]
    fn strips_csp_and_refresh_meta_tags() {
        let raw = r#"<html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'"><META HTTP-EQUIV="Refresh" CONTENT="0;url=https://evil.com"><meta name="description" content="Kept"></head><body></body></html>"#;
        let prepared = prepare_html(raw, None);
        let lower = prepared.html.to_ascii_lowercase();
        assert!(!lower.contains("content-security-policy"));
        assert!(!lower.contains("refresh"));
        assert!(lower.contains(r#"name="description""#));
    }

    #[test]
    fn extracts_title_and_description() {
        let raw = r#"<html><head><title>  My   Page  </title><meta name="description" content="Summary text"></head><body></body></html>"#;
        let prepared = prepare_html(raw, None);
        assert_eq!(prepared.title.as_deref(), Some("My Page"));
        assert_eq!(prepared.description.as_deref(), Some("Summary text"));
    }

    #[test]
    fn detects_empty_spa_shell_vs_ssr_page() {
        let spa = r#"<html><head><title>App</title></head><body><div id="root"></div><noscript>Enable JS</noscript><script src="/app.js"></script></body></html>"#;
        assert!(prepare_html(spa, None).is_likely_spa);

        let ssr = format!(
            r#"<html><head><title>Article</title></head><body><article><p>{}</p></article><script src="/analytics.js"></script></body></html>"#,
            "This is real server-rendered article content. ".repeat(4)
        );
        assert!(!prepare_html(&ssr, None).is_likely_spa);
    }

    #[test]
    fn handles_html_without_head_and_escapes_base_quotes() {
        let raw = "<p>Fragment</p>";
        let prepared = prepare_html(raw, Some(r#"https://example.com/?a="b""#));
        assert!(prepared
            .html
            .starts_with(r#"<head><meta charset="utf-8"><base href="https://example.com/?a=&quot;b&quot;" target="_blank"></head>"#));
    }

    #[test]
    fn preserves_textarea_and_skips_commented_head_and_handles_self_closing_script() {
        let raw = r#"<!-- <head> --><html><head><script src="app.js"/></head><body><textarea><script></textarea><p>Keep</p></body></html>"#;
        let prepared = prepare_html(raw, Some("https://example.com/"));
        assert!(prepared.html.contains("<p>Keep</p>"));
        assert!(prepared.html.contains("<textarea><script></textarea>"));
        assert!(prepared
            .html
            .contains(r#"<html><head><meta charset="utf-8"><base href="https://example.com/" target="_blank"></head>"#));
    }
}
