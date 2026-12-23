//! Markdown notes (ADR-0031): the links and headings the vault index reads
//! from a `.md` note, found by a small scanner over the text rather than by
//! the editor's remark pipeline, so the index runs natively and on wasm32
//! with exact byte ranges for rename rewriting.
//!
//! Links are Markdown links (`[text](Ideas.md)`, with `%20` or `<…>` for
//! spaces; images count) and wikilinks (`[[Ideas#Heading|text]]`, embeds
//! `![[…]]` included), also in the values of properties. Fenced code, inline
//! code and Obsidian `%%comments%%` hold none. Headings are ATX and setext, with an optional
//! Pandoc `{#id}` attribute. A line ends at `\n`, `\r\n` or a lone `\r`.

use std::borrow::Cow;
use std::ops::Range;

use crate::headings::Heading;
use crate::links::{Link, LinkSyntax, has_url_scheme};
use crate::properties::{HeaderFormat, HeaderSpan, header_span};
use crate::property_links::property_links;

/// Every vault link in a Markdown note's `text`, in source order. A link's
/// `range` covers its target as written: a Markdown link's destination (inside
/// `<…>` when it has them) or a wikilink's target, before any `|alias`. Its
/// `target` is that text with `%XX` escapes decoded for Markdown links.
pub fn extract_markdown_links(text: &str) -> Vec<Link> {
    let header = header_span(text, HeaderFormat::Markdown);
    let mut links = header.map_or_else(Vec::new, |header| property_links(text, header.yaml));
    let text = &*with_line_feeds(text);
    let mut i = body_start(text);
    let bytes = text.as_bytes();
    let mut dead = Dead::default();
    let mut definitions = std::collections::HashMap::new();
    let mut definition_lines = Vec::new();
    let code_lines = indented_code_lines(text, i);
    // Scan source in order so definitions inside excluded regions cannot shadow
    // real definitions. Keep external definitions too: the first definition wins.
    let mut pos = i;
    while pos < bytes.len() {
        if (pos == 0 || bytes[pos - 1] == b'\n')
            && let Some(end) = fence_end(text, pos)
        {
            pos = end;
            continue;
        }
        if pos == 0 || bytes[pos - 1] == b'\n' {
            let end = text[pos..].find('\n').map_or(text.len(), |n| pos + n);
            // A CRLF line ends before its `\r`, which is not part of a destination.
            let line = text[pos..end].strip_suffix('\r').unwrap_or(&text[pos..end]);
            if code_lines.contains(&pos) {
                pos = (end + 1).min(text.len());
                continue;
            }
            let trimmed = strip_block_prefixes(line);
            if trimmed.starts_with('[')
                && let Some(close) = closing_bracket(trimmed, 0)
                && let Some(destination) = trimmed[close + 1..].strip_prefix(':')
                && close > 1
            {
                let label = &trimmed[1..close];
                let dest = destination.trim_start();
                let synthetic = format!("[x]({dest})");
                if let Some((link, range, end_link)) = markdown_link(&synthetic, 0)
                    && end_link == synthetic.len()
                {
                    let start = pos + line.len() - dest.len() + range.start - 4;
                    let link = link.map(|mut link| {
                        link.range = start..start + range.len();
                        link
                    });
                    definitions.entry(normalize_label(label)).or_insert(link);
                    definition_lines.push(pos..(end + 1).min(text.len()));
                    pos = (end + 1).min(text.len());
                    continue;
                }
            }
        }
        match bytes[pos] {
            b'\\' => pos = (pos + 2).min(bytes.len()),
            b'`' => pos = skip_code_span(bytes, pos).unwrap_or_else(|| pos + run(bytes, pos, b'`')),
            b'%' if bytes.get(pos + 1) == Some(&b'%') => {
                pos = text[pos + 2..]
                    .find("%%")
                    .map_or(bytes.len(), |n| pos + n + 4);
            }
            b'$' if bytes.get(pos + 1) == Some(&b'$') => pos = display_math_end(text, pos),
            b'$' => pos = inline_math_end(text, pos).unwrap_or(pos + 1),
            b'^' if bytes[pos..].starts_with(b"^[[[") => pos += 2,
            // Lines inside a link's text are paragraph text, never definitions.
            b'[' => {
                pos = match wikilink(text, pos) {
                    Some((_, end)) => end,
                    None => markdown_link(text, pos).map_or(pos + 1, |(_, dest, _)| dest.start),
                };
            }
            _ => pos += 1,
        }
    }
    for lines in definition_lines {
        dead.add(lines);
    }
    while i < bytes.len() {
        if let Some(end) = dead.end_at(i) {
            i = end;
            continue;
        }
        if i == 0 || bytes[i - 1] == b'\n' {
            if let Some(end) = fence_end(text, i) {
                i = end;
                continue;
            }
            if code_lines.contains(&i) {
                let end = text[i..].find('\n').map_or(text.len(), |n| i + n);
                i = (end + 1).min(text.len());
                continue;
            }
        }
        match bytes[i] {
            b'\\' => i += 2,
            b'`' => i = skip_code_span(bytes, i).unwrap_or_else(|| i + run(bytes, i, b'`')),
            b'%' if bytes.get(i + 1) == Some(&b'%') => {
                i = text[i + 2..]
                    .find("%%")
                    .map_or(bytes.len(), |at| i + 2 + at + 2);
            }
            b'$' if bytes.get(i + 1) == Some(&b'$') => i = display_math_end(text, i),
            b'$' => i = inline_math_end(text, i).unwrap_or(i + 1),
            b'!' if bytes.get(i + 1) == Some(&b'[') => i += 1,
            // The first bracket is the inline footnote's: `^[[[Ideas]]]`.
            b'^' if bytes[i..].starts_with(b"^[[[") => i += 2,
            b'[' if let Some((link, end)) = wikilink(text, i) => {
                links.push(link);
                i = end;
            }
            b'[' => match markdown_link(text, i) {
                Some((link, dest, end)) => {
                    if let Some(link) = link {
                        links.push(link);
                    }
                    dead.add(dest.start..end);
                    i += 1;
                }
                None => {
                    if let Some(end) = closing_bracket(text, i) {
                        let label = &text[i + 1..end];
                        let (key, after) = if bytes.get(end + 1) == Some(&b'[') {
                            if let Some(explicit_end) = closing_bracket(text, end + 1) {
                                let explicit = &text[end + 2..explicit_end];
                                (
                                    if explicit.is_empty() { label } else { explicit },
                                    explicit_end + 1,
                                )
                            } else {
                                (label, end + 1)
                            }
                        } else {
                            (label, end + 1)
                        };
                        if let Some(link) = definitions.get(&normalize_label(key)) {
                            if let Some(link) = link {
                                links.push(link.clone());
                            }
                            i = after;
                            continue;
                        }
                    }
                    i += 1;
                }
            },
            _ => i += 1,
        }
    }
    links
}

/// The parts of a note that its links are not looked for in: definitions and
/// the destinations of links already found.
#[derive(Default)]
struct Dead {
    ranges: Vec<Range<usize>>,
    /// Where the first range that has not ended yet starts.
    next: Option<usize>,
}

impl Dead {
    fn add(&mut self, range: Range<usize>) {
        self.next = Some(self.next.map_or(range.start, |next| next.min(range.start)));
        self.ranges.push(range);
    }

    /// The end of the range `at` is in. `at` never goes back.
    fn end_at(&mut self, at: usize) -> Option<usize> {
        if self.next.is_none_or(|next| at < next) {
            return None;
        }
        self.ranges.retain(|range| at < range.end);
        self.next = self.ranges.iter().map(|range| range.start).min();
        let found = self.ranges.iter().find(|range| range.contains(&at))?;
        Some(found.end)
    }
}

/// `text` with each `\r` that ends a line on its own as a `\n`: they are both
/// one byte, so every offset stays the same.
pub(crate) fn with_line_feeds(text: &str) -> Cow<'_, str> {
    let mut parts = text.split('\r');
    let first = parts.next().unwrap_or_default();
    if parts.clone().all(|part| part.starts_with('\n')) {
        return Cow::Borrowed(text);
    }
    let mut out = String::with_capacity(text.len());
    out.push_str(first);
    for part in parts {
        out.push(if part.starts_with('\n') { '\r' } else { '\n' });
        out.push_str(part);
    }
    Cow::Owned(out)
}

/// The start offsets of the lines of indented code blocks at or after `start`.
/// Four spaces or a tab only open code after a blank line (or the top of the
/// note) outside a list: elsewhere they continue a paragraph or a list item,
/// as in the tab-nested lists Obsidian writes, and hold real links.
fn indented_code_lines(text: &str, start: usize) -> std::collections::HashSet<usize> {
    let mut lines = std::collections::HashSet::new();
    let (mut after_blank, mut in_list, mut in_code) = (true, false, false);
    let mut pos = start;
    while pos < text.len() {
        if let Some(end) = fence_end(text, pos) {
            (pos, after_blank, in_code) = (end, true, false);
            continue;
        }
        let end = text[pos..].find('\n').map_or(text.len(), |n| pos + n);
        let line = &text[pos..end];
        if line.trim().is_empty() {
            after_blank = true;
        } else {
            if line.starts_with("    ") || line.starts_with('\t') {
                if in_code || (after_blank && !in_list) {
                    lines.insert(pos);
                    in_code = true;
                }
            } else {
                in_code = false;
                if is_list_item(line) {
                    in_list = true;
                } else if after_blank {
                    in_list = false;
                }
            }
            after_blank = false;
        }
        pos = end + 1;
    }
    lines
}

/// Whether `line`, not indented as code, starts a list item.
fn is_list_item(line: &str) -> bool {
    let rest = line.trim_start_matches(' ');
    let rest = rest.trim_start_matches(|c: char| c.is_ascii_digit());
    let digits = line.trim_start_matches(' ').len() - rest.len();
    let marker = if digits == 0 {
        rest.strip_prefix(['-', '*', '+'])
    } else if digits <= 9 {
        rest.strip_prefix(['.', ')'])
    } else {
        None
    };
    marker.is_some_and(|after| {
        after.trim_end_matches('\r').is_empty() || after.starts_with([' ', '\t'])
    })
}

/// `line` without the blockquote markers and list item markers that open it,
/// so that a reference definition inside them is found at its start.
fn strip_block_prefixes(mut line: &str) -> &str {
    loop {
        line = line.trim_start_matches([' ', '\t']);
        if let Some(rest) = line.strip_prefix('>') {
            line = rest;
        } else if is_list_item(line) && !line.trim_end_matches('\r').is_empty() {
            let marker = line.find([' ', '\t']).unwrap_or(line.len());
            line = &line[marker..];
        } else {
            return line;
        }
    }
}

/// The index after the inline math `$…$` opening at `at`, when it is math, by
/// the rule of the live preview (`inlineMaths` in `markdown-maths.ts`), which
/// is Pandoc's: no space right inside either `$` and no digit right after the
/// second, so prices such as `$5 and $10` are text. The first `$` after the
/// opening one closes it or makes it text; two or more in a row are part of the
/// formula. It may go on over the lines of a paragraph.
fn inline_math_end(text: &str, at: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let blank = |b: u8| matches!(b, b' ' | b'\t' | b'\r' | b'\n');
    if bytes.get(at + 1).is_none_or(|b| blank(*b)) {
        return None;
    }
    let line_start = text[..at].rfind('\n').map_or(0, |n| n + 1);
    let in_row = unquoted(&text[line_start..at]).0.starts_with('|');
    let mut j = at + 1;
    while j < bytes.len() {
        match bytes[j] {
            // The end of its cell.
            b'|' if in_row => return None,
            b'\n' if !paragraph_goes_on(text, j) => return None,
            b'\\' if matches!(bytes.get(j + 1), Some(b'$' | b'\\')) => j += 1,
            b'$' => {
                let count = run(bytes, j, b'$');
                if count == 1 {
                    let closes =
                        !blank(bytes[j - 1]) && !bytes.get(j + 1).is_some_and(u8::is_ascii_digit);
                    return closes.then_some(j + 1);
                }
                j += count - 1;
            }
            _ => {}
        }
        j += 1;
    }
    None
}

/// The index after the display math `$$…$$` opening at `at`, or after its `$$`
/// alone when nothing closes it, which makes it text. Only math whose `$$` is
/// alone on its line may have blank lines.
fn display_math_end(text: &str, at: usize) -> usize {
    let open = at + 2;
    let line_start = text[..at].rfind('\n').map_or(0, |n| n + 1);
    let line_end = text[open..].find('\n').map_or(text.len(), |n| open + n);
    let starts_line = strip_block_prefixes(&text[line_start..at]).is_empty();
    let alone = starts_line && text[open..line_end].trim().is_empty();
    let mut end = text.len();
    if !alone {
        let mut from = line_end;
        while from < text.len() {
            let line = line_at(text, from + 1);
            let goes_on = if starts_line {
                !unquoted(line).0.trim().is_empty()
            } else {
                paragraph_goes_on(text, from) || unquoted(line).0.starts_with("$$")
            };
            if !goes_on {
                end = from;
                break;
            }
            from += 1 + line.len();
        }
    }
    text[open..end].find("$$").map_or(open, |n| open + n + 2)
}

/// The line that starts at `start`, without its line break.
fn line_at(text: &str, start: usize) -> &str {
    let rest = &text[start.min(text.len())..];
    rest.find('\n').map_or(rest, |end| &rest[..end])
}

/// `line` without the `>` marks and the indentation before its text, and how
/// many marks it has.
fn unquoted(line: &str) -> (&str, usize) {
    let rest = line.trim_start_matches([' ', '\t', '>']);
    let marks = line[..line.len() - rest.len()].matches('>').count();
    (rest, marks)
}

/// Whether `line` is a rule: three or more `*`, `-` or `_`.
fn is_rule(line: &str) -> bool {
    let marks: Vec<u8> = line.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    marks.len() >= 3
        && matches!(marks[0], b'*' | b'-' | b'_')
        && marks.iter().all(|mark| *mark == marks[0])
}

/// Whether the text of the line that ends at `line_end` goes on in the next
/// one, by what the two lines look like. In doubt it does not: a link is better
/// found in a formula than lost.
fn paragraph_goes_on(text: &str, line_end: usize) -> bool {
    let start = text[..line_end].rfind('\n').map_or(0, |n| n + 1);
    let (line, marks) = unquoted(&text[start..line_end]);
    let (next, next_marks) = unquoted(line_at(text, line_end + 1));
    // A heading or the row of a table is one line.
    let one_line = |line: &str| line.contains('|') || atx_title(line).is_some();
    let starts_block = next.trim().is_empty()
        || next_marks > marks
        || one_line(next)
        || is_list_item(next)
        || is_setext_underline(next)
        || is_rule(next)
        || next.starts_with('<')
        || ["$$", "```", "~~~"]
            .iter()
            .any(|mark| next.starts_with(mark));
    !starts_block && !one_line(strip_block_prefixes(line))
}

fn closing_bracket(text: &str, open: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut i = open + 1;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => i += 2,
            b']' => return Some(i),
            b'[' | b'\n' => return None,
            _ => i += 1,
        }
    }
    None
}

fn normalize_label(label: &str) -> String {
    let mut unescaped = String::new();
    let mut chars = label.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\\' && chars.peek().is_some_and(|c| c.is_ascii_punctuation()) {
            unescaped.push(chars.next().unwrap());
        } else {
            unescaped.push(ch);
        }
    }
    unescaped
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// Where the note's body starts: after its frontmatter, when it has some.
fn body_start(text: &str) -> usize {
    header_span(text, HeaderFormat::Markdown).map_or(0, |HeaderSpan { whole, .. }| {
        text[whole.end..]
            .find('\n')
            .map_or(text.len(), |at| whole.end + at + 1)
    })
}

/// The length of the run of `byte` starting at `at`.
fn run(bytes: &[u8], at: usize, byte: u8) -> usize {
    bytes[at..].iter().take_while(|b| **b == byte).count()
}

/// The index after the code span that opens at `at` (a run of backticks and
/// the next run of the same length), when it closes.
fn skip_code_span(bytes: &[u8], at: usize) -> Option<usize> {
    let n = run(bytes, at, b'`');
    let mut j = at + n;
    while j < bytes.len() {
        if bytes[j] == b'`' {
            let m = run(bytes, j, b'`');
            if m == n {
                return Some(j + m);
            }
            j += m;
        } else {
            j += 1;
        }
    }
    None
}

/// When the line starting at `start` opens a fenced code block, the index
/// after its closing line (the end of the text when it never closes).
fn fence_end(text: &str, start: usize) -> Option<usize> {
    let line_end = text[start..].find('\n').map_or(text.len(), |at| start + at);
    let line = &text[start..line_end];
    let trimmed = line.trim_start_matches(' ');
    if line.len() - trimmed.len() > 3 {
        return None;
    }
    let fence = trimmed
        .bytes()
        .next()
        .filter(|b| *b == b'`' || *b == b'~')?;
    let open = run(trimmed.as_bytes(), 0, fence);
    if open < 3 || (fence == b'`' && trimmed[open..].contains('`')) {
        return None;
    }
    let mut next = line_end + 1;
    while next < text.len() {
        let end = text[next..].find('\n').map_or(text.len(), |at| next + at);
        let candidate = text[next..end].trim_end();
        let candidate = candidate.trim_start_matches(' ');
        if text[next..end].len() - text[next..end].trim_start_matches(' ').len() <= 3
            && run(candidate.as_bytes(), 0, fence) >= open
            && candidate.bytes().all(|b| b == fence)
        {
            return Some((end + 1).min(text.len()));
        }
        next = end + 1;
    }
    Some(text.len())
}

/// The wikilink opening at `at`, when `[[` is there, and the index after it.
fn wikilink(text: &str, at: usize) -> Option<(Link, usize)> {
    let rest = text[at..].strip_prefix("[[")?;
    let inner_start = at + 2;
    let close = rest.find("]]")?;
    let inner = &rest[..close];
    // A `[[` inside opens a link of its own.
    if inner.contains('\n') || inner.contains("[[") {
        return None;
    }
    // The target ends at the first `|`; in a table cell the pipe is escaped.
    let mut target = inner.split_once('|').map_or(inner, |(target, _)| target);
    target = target.strip_suffix('\\').unwrap_or(target);
    let lead = target.len() - target.trim_start().len();
    let target = target.trim();
    if target.is_empty() {
        return None;
    }
    let start = inner_start + lead;
    Some((
        Link {
            target: target.to_owned(),
            range: start..start + target.len(),
            syntax: LinkSyntax::Wikilink,
        },
        inner_start + close + 2,
    ))
}

/// The Markdown link `[text](destination)` opening at `at`: its link when the
/// destination is a vault link (`None` for an external one), the raw
/// destination range, and the index after the closing parenthesis.
fn markdown_link(text: &str, at: usize) -> Option<(Option<Link>, Range<usize>, usize)> {
    let bytes = text.as_bytes();
    // The closing bracket of the link text.
    let mut depth = 0usize;
    let mut j = at;
    let close = loop {
        match *bytes.get(j)? {
            b'\\' => j += 1,
            b'`' => {
                if let Some(end) = skip_code_span(bytes, j) {
                    j = end - 1;
                }
            }
            b'\n' => {
                let rest = &text[j + 1..];
                let next = rest.find('\n').map_or(rest, |end| &rest[..end]);
                if next.trim().is_empty() {
                    return None;
                }
            }
            b'[' => depth += 1,
            b']' => {
                depth -= 1;
                if depth == 0 {
                    break j;
                }
            }
            _ => {}
        }
        j += 1;
    };
    if bytes.get(close + 1) != Some(&b'(') {
        return None;
    }
    let mut k = close + 2;
    while matches!(bytes.get(k), Some(b' ' | b'\t' | b'\n')) {
        k += 1;
    }
    let dest = if bytes.get(k) == Some(&b'<') {
        let end = k + 1 + text[k + 1..].find(['>', '\n'])?;
        if bytes[end] != b'>' {
            return None;
        }
        k + 1..end
    } else {
        let mut parens = 0usize;
        let mut end = k;
        while let Some(&b) = bytes.get(end) {
            match b {
                b'\\' => end += 1,
                b'(' => parens += 1,
                b')' if parens == 0 => break,
                b')' => parens -= 1,
                b' ' | b'\t' | b'\n' => break,
                _ => {}
            }
            end += 1;
        }
        k..end.min(bytes.len())
    };
    // An optional title, then the closing parenthesis.
    let mut m = if bytes.get(k) == Some(&b'<') {
        dest.end + 1
    } else {
        dest.end
    };
    while matches!(bytes.get(m), Some(b' ' | b'\t' | b'\n')) {
        m += 1;
    }
    if let Some(&quote @ (b'"' | b'\'' | b'(')) = bytes.get(m) {
        let closer = if quote == b'(' { b')' } else { quote };
        m += 1 + text[m + 1..].bytes().position(|b| b == closer)? + 1;
        while matches!(bytes.get(m), Some(b' ' | b'\t' | b'\n')) {
            m += 1;
        }
    }
    if bytes.get(m) != Some(&b')') {
        return None;
    }
    let raw = &text[dest.clone()];
    let target = percent_decode(raw);
    let link =
        (!raw.is_empty() && !has_url_scheme(&target) && !target.starts_with("//")).then(|| Link {
            target,
            range: dest.clone(),
            syntax: LinkSyntax::Markdown,
        });
    Some((link, dest, m + 1))
}

/// `raw` with its `%XX` escapes decoded, or as it is when they do not make
/// UTF-8.
pub(crate) fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let escaped = (bytes[i] == b'%')
            .then(|| bytes.get(i + 1..i + 3))
            .flatten()
            .and_then(|hex| std::str::from_utf8(hex).ok())
            .and_then(|hex| u8::from_str_radix(hex, 16).ok());
        match escaped {
            Some(byte) => {
                out.push(byte);
                i += 3;
            }
            None => {
                out.push(bytes[i]);
                i += 1;
            }
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| raw.to_owned())
}

/// A link destination written for a Markdown link: spaces and the characters
/// that would end or confuse the destination are `%XX`-escaped, as Obsidian
/// writes them (`My%20Note.md`).
pub(crate) fn percent_encode(target: &str) -> String {
    let mut out = String::with_capacity(target.len());
    for ch in target.chars() {
        match ch {
            ' ' | '%' | '(' | ')' | '<' | '>' | '[' | ']' | '\\' => {
                out.push_str(&format!("%{:02X}", ch as u32));
            }
            _ => out.push(ch),
        }
    }
    out
}

/// Every heading in a Markdown note's `text`, in source order: ATX
/// (`## Title`) and setext (`Title` over `===` or `---`), outside frontmatter
/// and fenced code. A trailing Pandoc attribute `{#id}` is the heading's
/// `label` and is not part of its text.
pub fn extract_markdown_headings(text: &str) -> Vec<Heading> {
    let mut headings = Vec::new();
    let text = &*with_line_feeds(text);
    let mut offset = body_start(text);
    let mut units = Utf16::default();
    let mut previous: Option<(usize, &str)> = None;
    while offset < text.len() {
        if let Some(end) = fence_end(text, offset) {
            offset = end;
            previous = None;
            continue;
        }
        let end = text[offset..]
            .find('\n')
            .map_or(text.len(), |at| offset + at);
        let line = text[offset..end].trim_end_matches('\r');
        if let Some(title) = atx_title(line) {
            headings.push(heading(title, units.offset(text, offset)));
            previous = None;
        } else if let Some((start, title)) = previous.filter(|_| is_setext_underline(line)) {
            headings.push(heading(title, units.offset(text, start)));
            previous = None;
        } else if line.trim().is_empty() {
            previous = None;
        } else {
            previous = Some((offset, line.trim()));
        }
        offset = end + 1;
    }
    headings
}

/// The title of an ATX heading line: up to three spaces of indent, one to six
/// `#`, a space, the title, and optional closing `#`s.
fn atx_title(line: &str) -> Option<&str> {
    let trimmed = line.trim_start_matches(' ');
    if line.len() - trimmed.len() > 3 {
        return None;
    }
    let level = trimmed.bytes().take_while(|b| *b == b'#').count();
    if !(1..=6).contains(&level) {
        return None;
    }
    let rest = &trimmed[level..];
    if !rest.is_empty() && !rest.starts_with([' ', '\t']) {
        return None;
    }
    let rest = rest.trim();
    let without_closing = rest.trim_end_matches('#');
    Some(
        if without_closing.len() == rest.len() || without_closing.ends_with([' ', '\t']) {
            without_closing.trim_end()
        } else {
            rest
        },
    )
}

fn is_setext_underline(line: &str) -> bool {
    let line = line.trim_end();
    let line = line.trim_start_matches(' ');
    !line.is_empty() && (line.bytes().all(|b| b == b'=') || line.bytes().all(|b| b == b'-'))
}

/// UTF-16 offsets of places in a text, asked for in order: each is counted
/// from the last, so a note of many headings is measured once.
#[derive(Default)]
struct Utf16 {
    byte: usize,
    units: usize,
}

impl Utf16 {
    fn offset(&mut self, text: &str, at: usize) -> usize {
        self.units += text[self.byte..at].encode_utf16().count();
        self.byte = at;
        self.units
    }
}

/// The heading `title` at `offset`, split into its text and optional `{#id}`
/// label.
fn heading(title: &str, offset: usize) -> Heading {
    let (written, label) = split_attribute(title);
    let text = plain_text(written);
    Heading {
        written: (text != written).then(|| written.to_owned()),
        text,
        offset,
        label,
    }
}

/// `title` without a trailing Pandoc attribute block, and the id in it.
fn split_attribute(title: &str) -> (&str, Option<String>) {
    let Some(body) = title.strip_suffix('}') else {
        return (title, None);
    };
    let Some(open) = body.rfind('{') else {
        return (title, None);
    };
    let id = body[open + 1..]
        .split_whitespace()
        .find_map(|part| part.strip_prefix('#'))
        .filter(|id| !id.is_empty());
    match id {
        Some(id) => (title[..open].trim_end(), Some(id.to_owned())),
        None => (title, None),
    }
}

/// A heading's text without its inline markup: link text instead of links,
/// and no emphasis, code or highlight marks.
fn plain_text(title: &str) -> String {
    let mut out = String::new();
    let mut chars = title.char_indices().peekable();
    while let Some((at, ch)) = chars.next() {
        match ch {
            '[' => {
                // `[text](dest)` and `[[Note|text]]` show their text.
                if title[at..].starts_with("[[")
                    && let Some(close) = title[at + 2..].find("]]")
                {
                    let inner = &title[at + 2..at + 2 + close];
                    out.push_str(inner.rsplit_once('|').map_or(inner, |(_, alias)| alias));
                    while chars.next_if(|(i, _)| *i < at + 2 + close + 2).is_some() {}
                } else {
                    continue;
                }
            }
            ']' => {
                if title[at..].starts_with("](")
                    && let Some(close) = title[at..].find(')')
                {
                    while chars.next_if(|(i, _)| *i <= at + close).is_some() {}
                }
            }
            '*' | '`' => {}
            '~' | '=' if title[at..].starts_with(ch.to_string().repeat(2).as_str()) => {
                chars.next();
            }
            _ => out.push(ch),
        }
    }
    out.trim().to_owned()
}

/// GitHub's heading anchors for `headings`, in order: lower-case, spaces to
/// hyphens, punctuation dropped, repeats suffixed `-1`, `-2`, ….
pub(crate) fn github_slugs(headings: &[Heading]) -> Vec<String> {
    let mut seen: Vec<(String, usize)> = Vec::new();
    headings
        .iter()
        .map(|heading| {
            let base: String = heading
                .text
                .to_lowercase()
                .chars()
                .filter_map(|ch| match ch {
                    ' ' => Some('-'),
                    '-' | '_' => Some(ch),
                    ch if ch.is_alphanumeric() => Some(ch),
                    _ => None,
                })
                .collect();
            match seen.iter_mut().find(|(slug, _)| *slug == base) {
                Some((_, count)) => {
                    *count += 1;
                    format!("{base}-{count}")
                }
                None => {
                    seen.push((base.clone(), 0));
                    base
                }
            }
        })
        .collect()
}

/// A heading's text as Obsidian compares it: in lower case, with a run of
/// spaces and of the punctuation its links leave out as one space.
fn loose_heading(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let words = text
        .split(|ch: char| ch.is_whitespace() || "!\"#$%&()*+,.:;<=>?@^`{|}~/[]\\".contains(ch))
        .filter(|word| !word.is_empty());
    for word in words {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(&word.to_lowercase());
    }
    out
}

/// The heading `fragment` points at in a Markdown note (ADR-0031): a
/// Pandoc `{#id}` first, then the heading's text, then the text as Obsidian
/// compares it, without case and punctuation, then its GitHub slug. A nested
/// `H1#H2` fragment names its last heading.
pub fn match_markdown_heading<'a>(headings: &'a [Heading], fragment: &str) -> Option<&'a Heading> {
    let fragment = fragment.rsplit('#').next().unwrap_or(fragment);
    headings
        .iter()
        .find(|heading| heading.label.as_deref() == Some(fragment))
        .or_else(|| headings.iter().find(|heading| heading.text == fragment))
        .or_else(|| {
            // `^id` names a block, not a heading.
            let wanted = loose_heading(fragment);
            if wanted.is_empty() || fragment.starts_with('^') {
                return None;
            }
            headings.iter().find(|heading| {
                let written = heading.written.as_deref();
                loose_heading(&heading.text) == wanted
                    || written.is_some_and(|written| loose_heading(written) == wanted)
            })
        })
        .or_else(|| {
            let slugs = github_slugs(headings);
            slugs
                .iter()
                .position(|slug| slug == fragment)
                .map(|at| &headings[at])
        })
}

#[cfg(test)]
mod scanner_regressions {
    use super::*;

    #[test]
    fn references_and_non_links() {
        let text = "    [[Hidden]]\n$[[Math]]$\n[one][ref] [ref][] [ref]\n\n[ref]: <My%20Note.md> \"title\"\n";
        let links = extract_markdown_links(text);
        assert_eq!(links.len(), 3);
        for link in links {
            assert_eq!(link.target, "My Note.md");
            assert_eq!(&text[link.range], "My%20Note.md");
        }
    }
}
