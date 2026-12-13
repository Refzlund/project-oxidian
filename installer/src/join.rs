/*
    ──────────────────────────────
              Join targets
    ──────────────────────────────
    The Rust twin of `packages/protocol/src/join.ts`: where a join code is used, read from this program's
    own file name, from a join page address, or from the download's Zone.Identifier stream; and the folder
    name a new vault gets.

    → KEY: every rule here must agree with join.ts. The tests run the same vectors as `join.test.ts`
      (INSTALLER_NAME_VECTORS and the vault-name cases); change both together.
    → GOTCHA: JavaScript's `\s` and `trim()` are not Rust's `is_whitespace` and `trim()`; `js_space` copies
      the JavaScript meaning. The 80-character cut counts code points on both sides (`Array.from` there,
      `chars()` here), so an emoji is never cut in half.
*/

use url::Url;

/** Where a join code is used: the server's origin, the vault's id on it, and the code. */
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JoinTarget {
    /** The server's origin, `https://…` (or `http://` for a local test server), without a trailing slash. */
    pub server: String,
    /** The vault's id on the server (`[A-Za-z0-9-][A-Za-z0-9_-]{0,63}`). */
    pub vault: String,
    /** The single-use join code (`[A-Za-z0-9_-]{8,64}`): a bearer secret until a device claims it. */
    pub code: String,
}

impl JoinTarget {
    /** The join page's address, `<server>/join/<vault>/<code>`; both ids are URL-safe by construction. */
    pub fn page_url(&self) -> String {
        format!("{}/join/{}/{}", self.server, self.vault, self.code)
    }
}

/// Whether `c` is in JavaScript's `\s` (WhiteSpace plus LineTerminator), which `trim()` also strips.
fn js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'..='\u{200A}'
            | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}'
    )
}

/** @description `s` without JavaScript's `trim()` whitespace at either end (so a name is trimmed as the server trims it). */
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(js_space)
}

fn is_vault_id(s: &str) -> bool {
    let bytes = s.as_bytes();
    let tail_ok = |b: &u8| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-';
    matches!(bytes.first(), Some(b) if b.is_ascii_alphanumeric() || *b == b'-')
        && bytes.len() <= 64
        && bytes.iter().all(tail_ok)
}

fn is_code(s: &str) -> bool {
    (8..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// `cleanServer` in join.ts: the origin of an `http(s)` address that has no path, query or fragment.
fn clean_server(server: &str) -> Option<String> {
    let trimmed = js_trim(server).trim_end_matches('/');
    let url = Url::parse(trimmed).ok()?;
    let scheme_ok = matches!(url.scheme(), "https" | "http");
    // JavaScript's `search`/`hash` are '' for a bare `?`/`#`, so only a non-empty one refuses.
    let extra = url.query().is_some_and(|q| !q.is_empty()) || url.fragment().is_some_and(|f| !f.is_empty());
    if !scheme_ok || url.path() != "/" || extra {
        return None;
    }
    Some(url.origin().ascii_serialization())
}

/**
 * @description A join target with its fields checked and the server reduced to its origin (`joinTarget` in
 *   join.ts), or None.
 */
pub fn join_target(server: &str, vault: &str, code: &str) -> Option<JoinTarget> {
    let server = clean_server(server)?;
    (is_vault_id(vault) && is_code(code)).then(|| JoinTarget { server, vault: vault.into(), code: code.into() })
}

/**
 * @description Reads a join page address, with or without a trailing `/…` such as `/setup.exe` (`parseJoinUrl`).
 * @example parse_join_url("https://sync.example.com/join/home/AbCd1234") → server, vault "home", code "AbCd1234"
 */
pub fn parse_join_url(link: &str) -> Option<JoinTarget> {
    let url = Url::parse(js_trim(link)).ok()?;
    let rest = url.path().strip_prefix("/join/")?;
    let mut parts = rest.splitn(3, '/');
    let vault = parts.next().filter(|s| !s.is_empty())?;
    let code = parts.next().filter(|s| !s.is_empty())?;
    // decodeURIComponent throws on a malformed escape; here that is simply no target.
    let decode = |s: &str| percent_encoding::percent_decode_str(s).decode_utf8().ok().map(|c| c.into_owned());
    join_target(&url.origin().ascii_serialization(), &decode(vault)?, &decode(code)?)
}

/**
 * @description Reads this program's own file name back into a target (`parseInstallerFileName`), tolerating a
 *   folder in front, a browser's ` (1)` for a repeated download and a missing `.exe`. None when the name
 *   carries no target (it was renamed).
 * @example parse_installer_file_name("Oxidian setup ~https~sync.example.com~home~AbCd1234efGH (1).exe")
 */
pub fn parse_installer_file_name(name: &str) -> Option<JoinTarget> {
    let base = name.rsplit(['\\', '/']).next().unwrap_or(name);
    let base = match base.len().checked_sub(4) {
        Some(at) if base.is_char_boundary(at) && base[at..].eq_ignore_ascii_case(".exe") => &base[..at],
        _ => base,
    };
    let base = strip_copy_number(base);

    // `~(https?)~([^~]+)~([^~]+)~([^~]+)$`: the last four `~` fields, each non-empty, after a `~`.
    let fields: Vec<&str> = base.rsplitn(5, '~').collect();
    let [code, vault, host, scheme, _before] = fields.as_slice() else { return None };
    if !matches!(*scheme, "https" | "http") || [code, vault, host].iter().any(|f| f.is_empty()) {
        return None;
    }
    join_target(&format!("{scheme}://{}", host.replacen('+', ":", 1)), vault, code)
}

/// Drops a trailing `\s*\(\d+\)` (a browser's " (1)" on a repeated download).
fn strip_copy_number(base: &str) -> &str {
    let Some(inner) = base.strip_suffix(')') else { return base };
    let Some(open) = inner.rfind('(') else { return base };
    let digits = &inner[open + 1..];
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return base;
    }
    inner[..open].trim_end_matches(js_space)
}

/**
 * @description The join target a browser recorded in a download's `Zone.Identifier` stream: `HostUrl=`, the
 *   download's own address (`…/join/<vault>/<code>/setup.exe`), and nothing else.
 *
 *   → GOTCHA: never `ReferrerUrl=`. That is the page that LINKED to the download, so a hostile page linking to
 *     the official program (e.g. on GitHub) could steer it to its own server by its own address.
 * @param stream - the stream's text (`[ZoneTransfer]`, `ZoneId=3`, `HostUrl=…`)
 */
pub fn parse_zone_identifier(stream: &str) -> Option<JoinTarget> {
    let value = |key: &str| {
        stream.lines().find_map(|line| {
            let (k, v) = line.trim().split_once('=')?;
            k.trim().eq_ignore_ascii_case(key).then(|| v.trim().to_string())
        })
    };
    parse_join_url(&value("HostUrl")?)
}

/**
 * @description The first join link in free text, such as a chat message pasted from the clipboard: each
 *   whitespace-separated word, stripped of surrounding quotes and brackets, is tried as a join page address.
 */
pub fn find_join_link(text: &str) -> Option<JoinTarget> {
    text.split(js_space)
        .map(|word| word.trim_matches(|c: char| matches!(c, '<' | '>' | '"' | '\'' | '(' | ')' | '[' | ']' | ',' | '.')))
        .find_map(parse_join_url)
}

/**
 * @description A folder name for a new vault, safe on every system (`vaultFolderName` in join.ts): no
 *   `<>:"/\|?*` or control characters, no leading dots, no trailing dots or spaces, not a reserved Windows
 *   name, at most 80 characters (code points). "Vault" when nothing usable is left.
 * @example vault_folder_name("Family: Home") → "Family Home"
 */
pub fn vault_folder_name(name: &str) -> String {
    let replaced: String = name
        .chars()
        .map(|c| if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c <= '\u{1F}' || c == '\u{7F}' { ' ' } else { c })
        .collect();

    let mut collapsed = String::with_capacity(replaced.len());
    for c in replaced.chars() {
        if js_space(c) {
            if !collapsed.ends_with(' ') {
                collapsed.push(' ');
            }
        } else {
            collapsed.push(c);
        }
    }
    let trimmed = js_trim(&collapsed).trim_start_matches('.');

    // `Array.from(tidy).slice(0, 80)`: whole code points.
    let cut = trimmed.char_indices().nth(80).map_or(trimmed.len(), |(at, _)| at);
    let cleaned = trimmed[..cut].trim_end_matches(['.', ' ']);

    if cleaned.is_empty() || is_reserved_windows_name(cleaned) { "Vault".into() } else { cleaned.into() }
}

/// `^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$`, ASCII case-insensitive.
fn is_reserved_windows_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).to_ascii_lowercase();
    let numbered = |prefix: &str| {
        stem.strip_prefix(prefix).is_some_and(|rest| rest.len() == 1 && rest.as_bytes()[0].is_ascii_digit())
    };
    matches!(stem.as_str(), "con" | "prn" | "aux" | "nul") || numbered("com") || numbered("lpt")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(server: &str, vault: &str, code: &str) -> Option<JoinTarget> {
        Some(JoinTarget { server: server.into(), vault: vault.into(), code: code.into() })
    }

    /// INSTALLER_NAME_VECTORS from packages/protocol/src/join.test.ts, verbatim.
    #[test]
    fn installer_name_vectors() {
        let vectors = [
            ("Oxidian setup ~https~sync.example.com~home~AbCd1234efGH.exe", target("https://sync.example.com", "home", "AbCd1234efGH")),
            ("Oxidian setup ~https~sync.example.com~home~AbCd1234efGH (1).exe", target("https://sync.example.com", "home", "AbCd1234efGH")),
            ("C:\\Users\\x\\Downloads\\Oxidian setup ~http~127.0.0.1+8787~my_vault~-_abcdEFGH12.exe", target("http://127.0.0.1:8787", "my_vault", "-_abcdEFGH12")),
            ("Oxidian setup ~https~sync.example.com~home~AbCd1234efGH", target("https://sync.example.com", "home", "AbCd1234efGH")),
            ("oxidian-setup.exe", None),
            ("Oxidian setup ~ftp~sync.example.com~home~AbCd1234efGH.exe", None),
            ("Oxidian setup ~https~sync.example.com~home~short.exe", None),
        ];
        assert_eq!(vectors.len(), 7, "the vector count in join.test.ts");
        for (name, expected) in vectors {
            assert_eq!(parse_installer_file_name(name), expected, "{name}");
        }
    }

    #[test]
    fn installer_names_beyond_the_shared_vectors() {
        // A host is reduced to its origin as JavaScript's URL does: lower case, default port dropped.
        assert_eq!(
            parse_installer_file_name("Oxidian setup ~https~Sync.Example.COM+443~home~AbCd1234efGH.EXE"),
            target("https://sync.example.com", "home", "AbCd1234efGH")
        );
        // Only the last four fields count, so a `~` earlier in the name is harmless.
        assert_eq!(
            parse_installer_file_name("a~b Oxidian setup ~https~sync.example.com~home~AbCd1234efGH (12).exe"),
            target("https://sync.example.com", "home", "AbCd1234efGH")
        );
        assert_eq!(parse_installer_file_name("Oxidian setup ~https~sync.example.com~_srv~AbCd1234efGH.exe"), None);
        assert_eq!(parse_installer_file_name("Oxidian setup ~https~~home~AbCd1234efGH.exe"), None);
        assert_eq!(parse_installer_file_name("https~sync.example.com~home~AbCd1234efGH.exe"), None);
        assert_eq!(parse_installer_file_name("Oxidian setup ~HTTPS~sync.example.com~home~AbCd1234efGH.exe"), None);
        assert_eq!(parse_installer_file_name("Oxidian setup ~https~sync.example.com/x~home~AbCd1234efGH.exe"), None);
        assert_eq!(parse_installer_file_name("ø.exe"), None);
    }

    /// The same cases as join.test.ts → "a join URL round-trips" and "a target keeps only the origin".
    #[test]
    fn join_urls_and_targets() {
        let t = target("https://sync.example.com", "home", "AbCd1234efGH");
        assert_eq!(t.as_ref().unwrap().page_url(), "https://sync.example.com/join/home/AbCd1234efGH");
        assert_eq!(parse_join_url("https://sync.example.com/join/home/AbCd1234efGH"), t);
        assert_eq!(parse_join_url("https://sync.example.com/join/home/AbCd1234efGH/vault.zip"), t);
        assert_eq!(parse_join_url("  https://sync.example.com/join/home/AbCd1234efGH  "), t);
        assert_eq!(parse_join_url("https://sync.example.com/api/vaults/home/claim"), None);
        assert_eq!(parse_join_url("not a url"), None);

        assert_eq!(join_target("https://sync.example.com/", "home", "AbCd1234efGH"), t);
        assert_eq!(join_target("https://sync.example.com/path", "home", "AbCd1234efGH"), None);
        assert_eq!(join_target("javascript:alert(1)", "home", "AbCd1234efGH"), None);
        assert_eq!(join_target("https://sync.example.com", "_server", "AbCd1234efGH"), None);
        assert_eq!(join_target("https://sync.example.com", "home", "a/b"), None);

        // Beyond join.test.ts: a malformed escape is no target (JavaScript's decodeURIComponent throws there).
        assert_eq!(parse_join_url("https://sync.example.com/join/%E0/AbCd1234efGH"), None);
        assert_eq!(parse_join_url("https://sync.example.com/join/home"), None);
        assert_eq!(parse_join_url("http://127.0.0.1:8787/join/v1/AbCd1234efGH/setup.exe"), target("http://127.0.0.1:8787", "v1", "AbCd1234efGH"));
    }

    #[test]
    fn zone_identifier_streams() {
        let chrome = "[ZoneTransfer]\r\nZoneId=3\r\nReferrerUrl=https://evil.example.com/join/home/ZZZZ1234efGH\r\nHostUrl=https://sync.example.com/join/home/AbCd1234efGH/setup.exe\r\n";
        assert_eq!(parse_zone_identifier(chrome), target("https://sync.example.com", "home", "AbCd1234efGH"));
        // A referrer never counts, even one shaped like a join page: it is whoever linked to the download.
        let referrer_only = "[ZoneTransfer]\nZoneId=3\nReferrerUrl=https://sync.example.com/join/home/AbCd1234efGH\nHostUrl=about:internet\n";
        assert_eq!(parse_zone_identifier(referrer_only), None);
        let official_download = "[ZoneTransfer]\nZoneId=3\nReferrerUrl=https://evil.example.com/join/home/AbCd1234efGH\nHostUrl=https://github.com/Refzlund/project-oxidian-server/releases/latest/download/oxidian-setup.exe\n";
        assert_eq!(parse_zone_identifier(official_download), None);
        assert_eq!(parse_zone_identifier("[ZoneTransfer]\nZoneId=3\n"), None);
        assert_eq!(parse_zone_identifier("[ZoneTransfer]\nZoneId=3\nHostUrl=https://github.com/x/y/releases/download/v1/oxidian-setup.exe\n"), None);
    }

    #[test]
    fn join_links_in_free_text() {
        let message = "Here you go: <https://sync.example.com/join/home/AbCd1234efGH>. See you!";
        assert_eq!(find_join_link(message), target("https://sync.example.com", "home", "AbCd1234efGH"));
        assert_eq!(find_join_link("https://example.com/ and nothing else"), None);
    }

    /// join.test.ts → "a vault folder name is safe on every system", then a few more of the same rules.
    #[test]
    fn vault_folder_names() {
        assert_eq!(vault_folder_name("Family: Home"), "Family Home");
        assert_eq!(vault_folder_name("Ærø / Øst"), "Ærø Øst");
        assert_eq!(vault_folder_name("  .hidden.  "), "hidden");
        assert_eq!(vault_folder_name("CON"), "Vault");
        assert_eq!(vault_folder_name("???"), "Vault");
        assert_eq!(vault_folder_name(&"x".repeat(200)).chars().count(), 80);
        assert_eq!(vault_folder_name(&format!("{}😀😀", "x".repeat(79))), "x".repeat(79) + "😀");

        assert_eq!(vault_folder_name("com1.txt"), "Vault");
        assert_eq!(vault_folder_name("com10"), "com10");
        assert_eq!(vault_folder_name("a\tb\u{3000}\u{3000}c"), "a b c");
        // U+0085 is Unicode whitespace but not JavaScript's `\s`; it is a C1 control, which the rule leaves.
        assert_eq!(vault_folder_name("a\u{85}b"), "a\u{85}b");
        assert_eq!(vault_folder_name(&format!("{}ab", "x".repeat(79))), "x".repeat(79) + "a");
        assert_eq!(vault_folder_name(&format!("{}😀", "x".repeat(79))), "x".repeat(79) + "😀");
        assert_eq!(vault_folder_name(&"é".repeat(100)).chars().count(), 80);
        assert_eq!(vault_folder_name("notes. . ."), "notes");
    }
}
