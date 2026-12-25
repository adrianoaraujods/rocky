//! Markdown notes (ADR-0031): the links and headings the vault index reads
//! from a `.md` note, found by a small scanner over the text rather than by
//! the editor's remark pipeline, so the index runs natively and on wasm32
//! with exact byte ranges for rename rewriting.
//!
//! Links are Markdown links (`[text](Ideas.md)`, with `%20` or `<…>` for
//! spaces; images count) and wikilinks (`[[Ideas#Heading|text]]`, embeds
//! `![[…]]` included), also in the values of properties and in HTML, comments
//! too, where paths in `href` and `src` count as well (ADR-0035). Fenced code,
//! inline code and Obsidian `%%comments%%` hold none. Headings are ATX and
//! setext, with an optional Pandoc `{#id}` attribute. A line ends at `\n`,
//! `\r\n` or a lone `\r`.

use std::borrow::Cow;
use std::collections::{HashMap, VecDeque};
use std::ops::Range;

use crate::headings::Heading;
use crate::links::{Link, LinkSyntax, has_url_scheme};
use crate::markdown_blocks::{LeafKind, Tag, blocks, inline_html_end, tag};
use crate::properties::{HeaderFormat, HeaderSpan, header_span};
use crate::property_links::property_links;

/// Every vault link in a Markdown note's `text`, in source order. A link's
/// `range` covers its target as written: a Markdown link's destination (inside
/// `<…>` when it has them), a wikilink's target, before any `|alias`, or the
/// value of an attribute. Its `target` is that text with `%XX` escapes decoded
/// for Markdown links and attributes.
pub fn extract_markdown_links(text: &str) -> Vec<Link> {
    let header = header_span(text, HeaderFormat::Markdown);
    let mut links = header.map_or_else(Vec::new, |header| property_links(text, header.yaml));
    let text = &*with_line_feeds(text);
    links.extend(links_in_blocks(
        text,
        body_start(text),
        None,
        &Definitions::new(),
    ));
    links
}

/// What each `[name]: Ideas.md` of a note names: none for the web. The first of
/// a name counts.
type Definitions = HashMap<String, Option<Link>>;

/// The links in the blocks of `text` from `start` on: a note, or some HTML
/// `within` one. What the note defines, which is `around` the HTML, goes before
/// what the HTML does.
fn links_in_blocks(
    text: &str,
    start: usize,
    within: Option<(&Part, usize)>,
    around: &Definitions,
) -> Vec<Link> {
    let mut texts = Vec::new();
    let mut definitions = Cow::Borrowed(around);
    for leaf in blocks(text, start, within.is_some()).leaves {
        let part = Part::new(text, &leaf.lines, within);
        let mut from = 0;
        if leaf.kind == LeafKind::Paragraph {
            while let Some((name, link, end)) = definition(&part.text, from) {
                let link = link.map(|link| part.placed(link));
                definitions.to_mut().entry(name).or_insert(link);
                from = end;
            }
        }
        texts.push((leaf.kind, part, from));
    }
    let mut links = Vec::new();
    for (kind, part, from) in texts {
        if kind == LeafKind::Html {
            links.extend(html_links(&part, 0..part.text.len(), &definitions));
        } else {
            scan(&part, from, &definitions, &mut links);
        }
    }
    links
}

/// The links in the HTML at `range` of `part`, a block or a tag of a note with
/// these `definitions` (ADR-0035): it is read as a note of its own whose tags
/// are only text.
fn html_links(part: &Part, range: Range<usize>, definitions: &Definitions) -> Vec<Link> {
    let html = &*with_whole_tags(&part.text[range.clone()]);
    if !html.contains(['[', '=']) {
        return Vec::new();
    }
    // A definition cannot be right under text, but may be under this.
    let first = line_at(html, 0);
    let second = (first.len() + 1).min(html.len());
    let defines = || {
        let line = line_at(html, second);
        definition(html, second + line.len() - line.trim_start().len()).is_some()
    };
    let start = if first.trim_end() == "<!--" && defines() {
        second
    } else {
        0
    };
    links_in_blocks(html, start, Some((part, range.start)), definitions)
}

/// `html` with each tag on one line, so that a `>` at the start of one never
/// reads as a quote. Every offset stays the same.
fn with_whole_tags(html: &str) -> Cow<'_, str> {
    let mut out = Cow::Borrowed(html);
    let mut at = 0;
    while let Some(open) = html[at..].find('<') {
        let open = at + open;
        at = open + 1;
        let Some(tag) = tag(html, open) else { continue };
        let source = &html[open..tag.end];
        at = tag.end;
        if source.contains('\n') && !source.lines().any(|line| line.trim().is_empty()) {
            let line = source.replace(['\n', '\r'], " ");
            out.to_mut().replace_range(open..tag.end, &line);
        }
    }
    out
}

/// The lines of a block as one text, without what is before each in the note.
struct Part<'a> {
    text: Cow<'a, str>,
    /// Where each line starts in `text`, and in what the block is in.
    lines: Vec<(usize, usize)>,
    /// The HTML the block is in, if any, and where in its part that starts.
    within: Option<(&'a Part<'a>, usize)>,
}

impl<'a> Part<'a> {
    fn new(source: &'a str, lines: &[Range<usize>], within: Option<(&'a Part<'a>, usize)>) -> Self {
        let first = lines.first().map_or(0, |line| line.start);
        if lines.windows(2).all(|two| two[0].end + 1 == two[1].start) {
            let end = lines.last().map_or(0, |line| line.end);
            return Self {
                text: Cow::Borrowed(&source[first..end]),
                lines: vec![(0, first)],
                within,
            };
        }
        let mut text = String::new();
        let mut places = Vec::with_capacity(lines.len());
        for line in lines {
            if !places.is_empty() {
                text.push('\n');
            }
            places.push((text.len(), line.start));
            text.push_str(&source[line.clone()]);
        }
        Self {
            text: Cow::Owned(text),
            lines: places,
            within,
        }
    }

    /// `link`, found in this part, with its place in the note. A target is
    /// always on one line.
    fn placed(&self, mut link: Link) -> Link {
        let line = self
            .lines
            .partition_point(|(at, _)| *at <= link.range.start);
        let (at, start) = self.lines[line - 1];
        link.range = link.range.start - at + start..link.range.end - at + start;
        let Some((part, from)) = self.within else {
            return link;
        };
        link.range = link.range.start + from..link.range.end + from;
        part.placed(link)
    }
}

/// Adds the links in the text of `part` from `i` on to `links`. In HTML the tags
/// are part of the text, but for the addresses they have.
fn scan(part: &Part, mut i: usize, definitions: &Definitions, links: &mut Vec<Link>) {
    let text = &*part.text;
    let bytes = text.as_bytes();
    let mut dead = Dead::default();
    let mut addresses = VecDeque::new();
    let mut tag_end = 0;
    while i < bytes.len() {
        while let Some(link) = addresses.pop_front_if(|link: &mut Link| link.range.start <= i) {
            if link.range.start == i {
                i = link.range.end;
                links.push(part.placed(link));
            }
        }
        if let Some(end) = dead.end_at(i) {
            i = end;
            continue;
        }
        if i >= bytes.len() {
            return;
        }
        match bytes[i] {
            b'\\' => i += 2,
            b'`' => i = skip_code_span(bytes, i).unwrap_or_else(|| i + run(bytes, i, b'`')),
            // One left open hides the rest of its line.
            b'%' if bytes.get(i + 1) == Some(&b'%') => {
                let line = line_at(text, i + 2);
                i += 2 + line.find("%%").map_or(line.len(), |at| at + 2);
            }
            b'$' if bytes.get(i + 1) == Some(&b'$') => i = display_math_end(bytes, i),
            b'$' => i = inline_math_end(bytes, i).unwrap_or(i + 1),
            b'<' if part.within.is_some() => {
                if i >= tag_end
                    && let Some(tag) = tag(text, i)
                {
                    tag_end = tag.end;
                    addresses.extend(addresses_in(text, &tag));
                }
                i += 1;
            }
            b'<' => match inline_html_end(text, i) {
                Some(end) => {
                    links.extend(html_links(part, i..end, definitions));
                    i = end;
                }
                None => i = autolink_end(text, i).unwrap_or(i + 1),
            },
            b'!' if bytes.get(i + 1) == Some(&b'[') => i += 1,
            // The first bracket is the inline footnote's: `^[[[Ideas]]]`.
            b'^' if bytes[i..].starts_with(b"^[[[") => i += 2,
            b'[' if let Some((link, end)) = wikilink(text, i) => {
                links.push(part.placed(link));
                i = end;
            }
            b'[' => match markdown_link(text, i) {
                Some((link, dest, end)) => {
                    links.extend(link.map(|link| part.placed(link)));
                    dead.add(dest.start..end);
                    i += 1;
                }
                // In HTML a definition can be right under text.
                None if part.within.is_some() && definition(text, i).is_some() => i += 1,
                None => match reference(text, i, definitions) {
                    Some((link, end)) => {
                        links.extend(link.cloned());
                        i = end;
                    }
                    None => i += 1,
                },
            },
            _ => i += 1,
        }
    }
}

/// The link of the `[text][name]`, `[name][]` or `[name]` at `at`, when its
/// name is defined, and the index after it.
fn reference<'a>(
    text: &str,
    at: usize,
    definitions: &'a Definitions,
) -> Option<(Option<&'a Link>, usize)> {
    let end = closing_bracket(text, at)?;
    let label = &text[at + 1..end];
    let explicit = (text.as_bytes().get(end + 1) == Some(&b'['))
        .then(|| closing_bracket(text, end + 1))
        .flatten();
    let (name, after) = match explicit {
        Some(close) if close > end + 2 => (&text[end + 2..close], close + 1),
        Some(close) => (label, close + 1),
        None => (label, end + 1),
    };
    let link = definitions.get(&normalize_label(name))?;
    Some((link.as_ref(), after))
}

/// The definition at `at` in a paragraph, `[name]: Ideas.md "title"`: its name,
/// its link, none for the web, and where the text after it starts.
pub(crate) fn definition(text: &str, at: usize) -> Option<(String, Option<Link>, usize)> {
    if !text[at..].starts_with('[') {
        return None;
    }
    let close = closing_bracket(text, at)?;
    let label = &text[at + 1..close];
    if label.trim().is_empty() || !text[close + 1..].starts_with(':') {
        return None;
    }
    let (blank, bytes) = (
        |b: &u8| matches!(b, b' ' | b'\t' | b'\r' | b'\n'),
        text.as_bytes(),
    );
    let skip = |from: usize| from + bytes[from..].iter().take_while(|b| blank(b)).count();
    let dest_start = skip(close + 2);
    let dest = destination(text, dest_start)?;
    let after = dest.end + usize::from(bytes.get(dest_start) == Some(&b'<'));
    if dest.is_empty() && after == dest.end {
        return None;
    }
    let line_end = |from: usize| {
        let line = line_at(text, from);
        line.trim()
            .is_empty()
            .then(|| (from + line.len() + 1).min(text.len()))
    };
    let title = skip(after);
    let titled = (title > after)
        .then(|| title_end(text, title))
        .flatten()
        .and_then(line_end);
    let end = titled.or_else(|| line_end(after))?;
    Some((normalize_label(label), vault_link(text, dest), end))
}

/// The index after the title that opens at `at`: `"…"`, `'…'` or `(…)`.
fn title_end(text: &str, at: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let closer = match bytes.get(at)? {
        b'(' => b')',
        quote @ (b'"' | b'\'') => *quote,
        _ => return None,
    };
    let mut i = at + 1;
    while bytes.get(i)? != &closer {
        i += if bytes[i] == b'\\' { 2 } else { 1 };
    }
    Some(i + 1)
}

/// The index after the `<https://…>` at `at`, whose address is no other link.
fn autolink_end(text: &str, at: usize) -> Option<usize> {
    let rest = &text[at + 1..];
    let end = rest.find(|c: char| c.is_whitespace() || matches!(c, '<' | '>'))?;
    (rest[end..].starts_with('>') && has_url_scheme(&rest[..end])).then_some(at + end + 2)
}

/// The links in the `href` and `src` of `tag`.
fn addresses_in(text: &str, tag: &Tag) -> Vec<Link> {
    let named = |name: &str| {
        ["href", "src"]
            .iter()
            .any(|one| one.eq_ignore_ascii_case(name))
    };
    let addresses = tag
        .attributes
        .iter()
        .filter(|(name, _)| named(&text[name.clone()]));
    addresses
        .filter_map(|(_, value)| {
            Some(Link {
                target: address_target(&text[value.clone()])?,
                range: value.clone(),
                syntax: LinkSyntax::Html,
            })
        })
        .collect()
}

/// The characters of HTML that a file's name in an attribute may be written
/// with.
const ENTITIES: [(&str, &str); 6] = [
    ("&quot;", "\""),
    ("&apos;", "'"),
    ("&#39;", "'"),
    ("&lt;", "<"),
    ("&gt;", ">"),
    ("&amp;", "&"),
];

fn decode_entities(raw: &str) -> Cow<'_, str> {
    if !raw.contains('&') {
        return Cow::Borrowed(raw);
    }
    let decoded = ENTITIES
        .iter()
        .fold(raw.to_owned(), |text, (entity, char)| {
            text.replace(entity, char)
        });
    Cow::Owned(decoded)
}

/// The target of the address `raw` in an attribute, when it is the path of a
/// file from the note (`pictures/a.png`): one for the web, a part of the page or
/// a name without an extension is none. It always starts with `./` or `../`: a
/// page finds a file by its path alone, never by its name.
fn address_target(raw: &str) -> Option<String> {
    let address = decode_entities(raw);
    let path = address.split('#').next().unwrap_or_default();
    let name = path.rsplit('/').next().unwrap_or_default();
    let (stem, extension) = name.rsplit_once('.')?;
    if stem.trim_matches('.').is_empty()
        || extension.is_empty()
        || path.starts_with('/')
        || path.contains(['?', '\n', '\\'])
        || address.trim() != address
        || has_url_scheme(&address)
    {
        return None;
    }
    let target = percent_decode(&address);
    let relative = target.starts_with("./") || target.starts_with("../");
    Some(if relative {
        target
    } else {
        format!("./{target}")
    })
}

/// `target`, the path of a file from the note, as the address of an attribute
/// that `written` is in now: in the same quotes, if any, and with the same
/// characters escaped. A part after `#` stays as it is.
pub(crate) fn address(target: &str, written: &str, quote: Option<char>) -> String {
    let (path, _) = target.split_once('#').unwrap_or((target, ""));
    // An entity has a `#` too.
    let part = written
        .match_indices('#')
        .find(|(at, _)| !written[..*at].ends_with('&'));
    let (old, part) = written.split_at(part.map_or(written.len(), |(at, _)| at));
    let short = path.strip_prefix("./").unwrap_or(path);
    let path = if old.starts_with("./") || has_url_scheme(short) {
        path
    } else {
        short
    };
    let spaces = old.contains(' ');
    let only_ascii = old.is_ascii() && !percent_decode(old).is_ascii();
    let mut out = String::new();
    for c in path.chars() {
        let escaped = match c {
            ' ' => !spaces,
            '\'' => quote != Some('"'),
            '=' => quote.is_none(),
            '%' | '(' | ')' | '<' | '>' | '[' | ']' | '\\' | '"' | '?' | '`' | '&' => true,
            c => !c.is_ascii() && only_ascii,
        };
        if escaped {
            let mut bytes = [0; 4];
            for byte in c.encode_utf8(&mut bytes).bytes() {
                out.push_str(&format!("%{byte:02X}"));
            }
        } else {
            out.push(c);
        }
    }
    out + part
}

/// The parts of a text that its links are not looked for in: the destinations of
/// links already found.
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

/// The index after the inline math `$…$` opening at `at`, when it is math, by
/// the rule of the live preview (`inlineMaths` in `markdown-maths.ts`), which
/// is Pandoc's: no space right inside either `$` and no digit right after the
/// second, so prices such as `$5 and $10` are text. The first `$` after the
/// opening one closes it or makes it text; two or more in a row are part of the
/// formula. It may go on over the lines of a paragraph.
fn inline_math_end(bytes: &[u8], at: usize) -> Option<usize> {
    let blank = |b: u8| matches!(b, b' ' | b'\t' | b'\r' | b'\n');
    if bytes.get(at + 1).is_none_or(|b| blank(*b)) {
        return None;
    }
    let mut j = at + 1;
    while j < bytes.len() {
        match bytes[j] {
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

/// The index after the display math `$$…$$` opening at `at` in a text, or after
/// its `$$` alone when nothing closes it, which makes it text.
fn display_math_end(bytes: &[u8], at: usize) -> usize {
    let size = run(bytes, at, b'$');
    let open = at + size;
    let mut j = open;
    while j < bytes.len() {
        let count = run(bytes, j, b'$');
        if count == size {
            return j + count;
        }
        j += count.max(1);
    }
    open
}

/// The index after the block of display math that opens at `at`, by the rule
/// of `closingOf` in `markdown-maths.ts`: only one whose `$$` is alone on its
/// line may have blank lines, and only while what follows them could be maths.
/// One just typed, or left open, would otherwise pair with the next formula's
/// and take all the text between them.
pub(crate) fn math_block_end(text: &str, at: usize) -> Option<usize> {
    let size = run(text.as_bytes(), at, b'$');
    if size < 2 {
        return None;
    }
    let before = &text[line_start(text, at)..at];
    let quotes = before.matches('>').count();
    let item = before.rsplit('>').next().unwrap_or(before);
    // The text of a list item is indented as far as its first line's.
    let indent = if item.trim().is_empty() {
        0
    } else {
        item.len()
    };
    let mut from = at + size;
    let mut line = line_at(text, from);
    let alone = line.trim().is_empty();
    let mut after_blank = false;
    loop {
        if let Some((start, count)) = closing_dollars(line, size) {
            let rest = &line[start + count..];
            return rest.trim().is_empty().then_some(from + start + count);
        }
        from += line.len() + 1;
        if from > text.len() {
            return None;
        }
        let whole = line_at(text, from);
        line = after_quotes(whole, quotes)?;
        from += whole.len() - line.len();
        if line.trim().is_empty() {
            if !alone {
                return None;
            }
            after_blank = true;
        } else if (after_blank && is_note_text(line)) || indent_of(line) < indent {
            return None;
        }
    }
}

/// Where the first run of at least `size` dollars in `line` starts, and its
/// length.
fn closing_dollars(line: &str, size: usize) -> Option<(usize, usize)> {
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => i += 2,
            b'$' => {
                let count = run(bytes, i, b'$');
                if count >= size {
                    return Some((i, count));
                }
                i += count;
            }
            _ => i += 1,
        }
    }
    None
}

/// `line` after its first `count` quote marks, when it has them.
fn after_quotes(mut line: &str, count: usize) -> Option<&str> {
    for _ in 0..count {
        line = line.trim_start_matches([' ', '\t']).strip_prefix('>')?;
    }
    Some(line)
}

/// How many columns `line` is indented by.
fn indent_of(line: &str) -> usize {
    let blank = line.bytes().take_while(|b| matches!(b, b' ' | b'\t'));
    blank.fold(0, |at, b| if b == b'\t' { at + 4 - at % 4 } else { at + 1 })
}

/// Whether a line after a blank one is the note's own text, not a formula's:
/// `isNoteText` in `markdown-maths.ts`.
fn is_note_text(line: &str) -> bool {
    if line.contains(['\\', '{', '}']) {
        return false;
    }
    let (longest, in_a_row) = words(line);
    let two_words = longest >= 4 || in_a_row >= 2;
    starts_note_block(line) || in_a_row >= 3 || (two_words && !line.contains(['^', '_', '=', '&']))
}

/// Whether `line` starts a block that no formula has.
fn starts_note_block(line: &str) -> bool {
    let line = line.trim();
    let hashes = run(line.as_bytes(), 0, b'#');
    let heading = (1..=6).contains(&hashes) && line[hashes..].starts_with(char::is_whitespace);
    let fence = ["```", "~~~"].iter().any(|mark| {
        line.strip_prefix(mark).is_some_and(|info| {
            info.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        })
    });
    let link = line.strip_prefix('!').unwrap_or(line).starts_with("[[");
    let digits = line.trim_start_matches(|c: char| c.is_ascii_digit());
    let item = if digits.len() == line.len() {
        line.strip_prefix(['-', '*', '+'])
    } else {
        digits.strip_prefix(['.', ')'])
    };
    let item = item.is_some_and(|item| {
        let text = item.trim_start();
        let task = ["[ ]", "[x]", "[X]"].iter().any(|task| {
            text.strip_prefix(task)
                .is_some_and(|rest| rest.starts_with(char::is_whitespace))
        });
        let letters = text.chars().take(2).filter(|c| c.is_alphabetic()).count();
        text.len() < item.len() && (task || letters == 2)
    });
    let table = line.strip_prefix('|').is_some_and(|cell| {
        let cell = cell.trim_start_matches(|c: char| c == ':' || c.is_whitespace());
        cell.starts_with("--")
    });
    let rule = line.len() >= 3
        && ['-', '*']
            .iter()
            .any(|mark| line.chars().all(|c| c == *mark));
    heading || line.starts_with('>') || fence || link || item || table || rule
}

/// The length of the longest word of `line`, and how many words of two letters
/// or more follow each other with only spaces and commas between them, at most.
fn words(line: &str) -> (usize, usize) {
    let (mut longest, mut most, mut in_a_row) = (0, 0, 0);
    let mut rest = line;
    loop {
        let word_start = rest.find(char::is_alphabetic).unwrap_or(rest.len());
        let (between, word) = rest.split_at(word_start);
        if word.is_empty() {
            return (longest, most);
        }
        if !between.chars().all(|c| c == ',' || c.is_whitespace()) {
            in_a_row = 0;
        }
        let word_end = word
            .find(|c: char| !c.is_alphabetic())
            .unwrap_or(word.len());
        let letters = word[..word_end].chars().count();
        longest = longest.max(letters);
        in_a_row = if letters >= 2 { in_a_row + 1 } else { 0 };
        most = most.max(in_a_row);
        rest = &word[word_end..];
    }
}

/// Where the line `at` is in starts.
fn line_start(text: &str, at: usize) -> usize {
    text[..at].rfind('\n').map_or(0, |n| n + 1)
}

/// The line that starts at `start`, without its line break.
fn line_at(text: &str, start: usize) -> &str {
    let rest = &text[start.min(text.len())..];
    rest.find('\n').map_or(rest, |end| &rest[..end])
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
pub(crate) fn run(bytes: &[u8], at: usize, byte: u8) -> usize {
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

/// The wikilink opening at `at`, when `[[` is there, and the index after it.
pub(crate) fn wikilink(text: &str, at: usize) -> Option<(Link, usize)> {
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
    let dest = destination(text, k)?;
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
    Some((vault_link(text, dest.clone()), dest, m + 1))
}

/// Where the destination that starts at `at` is, inside its `<…>` if it has
/// them. It may be empty.
fn destination(text: &str, at: usize) -> Option<Range<usize>> {
    let bytes = text.as_bytes();
    if bytes.get(at) == Some(&b'<') {
        let end = at + 1 + text[at + 1..].find(['>', '\n'])?;
        return (bytes[end] == b'>').then_some(at + 1..end);
    }
    let mut parens = 0usize;
    let mut end = at;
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
    Some(at..end.min(bytes.len()))
}

/// The link to the destination at `dest`; none when it is empty or on the web.
fn vault_link(text: &str, dest: Range<usize>) -> Option<Link> {
    let raw = &text[dest.clone()];
    let target = percent_decode(raw);
    let inside = !raw.is_empty() && !has_url_scheme(&target) && !target.starts_with("//");
    inside.then_some(Link {
        target,
        range: dest,
        syntax: LinkSyntax::Markdown,
    })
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
/// and what is not Markdown's own text, such as fenced code. A trailing Pandoc attribute `{#id}` is the heading's
/// `label` and is not part of its text.
pub fn extract_markdown_headings(text: &str) -> Vec<Heading> {
    let mut headings = Vec::new();
    let text = &*with_line_feeds(text);
    let mut offset = body_start(text);
    let mut units = Utf16::default();
    let mut previous: Option<(usize, &str)> = None;
    let mut foreign = blocks(text, offset, false).foreign.into_iter().peekable();
    while offset < text.len() {
        let end = text[offset..]
            .find('\n')
            .map_or(text.len(), |at| offset + at);
        if let Some(part) = foreign.next_if(|part| part.start <= end) {
            // From the line after it.
            let after = part.end.max(offset + 1) - 1;
            offset = text[after..]
                .find('\n')
                .map_or(text.len(), |at| after + at + 1);
            previous = None;
            continue;
        }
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
pub(crate) fn atx_title(line: &str) -> Option<&str> {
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
