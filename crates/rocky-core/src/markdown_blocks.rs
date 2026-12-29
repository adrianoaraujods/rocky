//! The blocks of a Markdown note, as CommonMark and the live preview read
//! them (`markdown-parse.ts`): which lines are text, HTML or a table, and which
//! are code or maths. What starts in one block, such as a code span or a fence
//! in a quote, never goes on in the next, so links are looked for in one block
//! at a time.

use std::collections::HashSet;
use std::ops::Range;

use crate::look_ahead::{Ahead, title_closer};
use crate::markdown::{DefinitionStart, blank_line_end, math_block_end, run, title_place};

/// A part of a note that can hold links: its lines, without the quote marks
/// and the indentation of what it is in, nor their line breaks.
#[derive(Debug)]
pub(crate) struct Leaf {
    pub kind: LeafKind,
    pub lines: Vec<Range<usize>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LeafKind {
    /// A paragraph, which may start with definitions.
    Paragraph,
    /// A heading, or the cell of a table.
    Line,
    Html,
}

/// The blocks of a note with links in them, and where its other text is that is
/// not Markdown's own: fenced code, HTML, maths and comments of several lines.
#[derive(Debug, Default)]
pub(crate) struct Blocks {
    pub leaves: Vec<Leaf>,
    pub foreign: Vec<Range<usize>>,
}

/// Reads the blocks of `text`, whose lines all end at `\n`, from `start` on.
/// The inside of an HTML block is read `in_html`: a tag starts no other there.
pub(crate) fn blocks(text: &str, start: usize, in_html: bool) -> Blocks {
    let mut parser = Parser {
        text,
        in_html,
        found: Blocks::default(),
        containers: Containers::default(),
        open: Open::None,
    };
    let mut at = start;
    while at < text.len() {
        at = parser.line(at);
    }
    parser.close();
    parser.found
}

/// What other blocks are in.
#[derive(Debug)]
enum Container {
    Quote,
    /// Its text is indented by `width`. One with nothing after its marker is
    /// `empty` until its first text.
    Item {
        width: usize,
        empty: bool,
    },
    Footnote,
}

#[derive(Debug, Default)]
struct Containers {
    all: Vec<Container>,
    /// Which of them are quotes, so that a blank line, which is in every item
    /// but in no quote, does not go through them all.
    quotes: Vec<usize>,
}

impl Containers {
    fn push(&mut self, container: Container) {
        if matches!(container, Container::Quote) {
            self.quotes.push(self.all.len());
        }
        self.all.push(container);
    }

    fn truncate(&mut self, depth: usize) {
        self.all.truncate(depth);
        self.quotes
            .truncate(self.quotes.partition_point(|at| *at < depth));
    }

    /// In how many of the first `limit` a blank line is that is in `depth`.
    fn around_blank(&self, depth: usize, limit: usize) -> usize {
        let quotes = &self.quotes[self.quotes.partition_point(|at| *at < depth)..];
        let limit = quotes.first().map_or(limit, |quote| limit.min(*quote));
        // Only the last can be empty.
        match limit.checked_sub(1).map(|last| &self.all[last]) {
            Some(Container::Item { empty: true, .. }) => depth.max(limit - 1),
            _ => limit,
        }
    }

    /// Goes over what the line at `start` repeats of the first `limit` of them,
    /// and says in how many it is.
    fn enter(&self, limit: usize, text: &str, start: usize, end: usize) -> (Cursor, usize) {
        let mut cursor = Cursor::new(start);
        for (depth, container) in self.all[..limit].iter().enumerate() {
            let (next, indent) = cursor.indent(text, end);
            if next == end {
                return (cursor, self.around_blank(depth, limit));
            }
            let width = match container {
                Container::Quote if indent < 4 && text[next..end].starts_with('>') => {
                    cursor.go_to(next, indent, next + 1);
                    cursor.skip_blanks(text, end, 1);
                    continue;
                }
                Container::Quote => return (cursor, depth),
                Container::Item { width, .. } => *width,
                Container::Footnote => 4,
            };
            if indent < width {
                return (cursor, depth);
            }
            cursor.skip_blanks(text, end, width);
        }
        (cursor, limit)
    }
}

/// The block that the next line may go on.
#[derive(Debug)]
enum Open {
    None,
    Paragraph {
        lines: Vec<Range<usize>>,
        definitions: Definitions,
    },
    Table,
    Fence {
        start: usize,
        mark: u8,
        size: usize,
    },
    Html {
        end: HtmlEnd,
        lines: Vec<Range<usize>>,
    },
}

/// What ends a block of HTML: a line with one of these, or a blank line.
type HtmlEnd = Option<&'static [&'static str]>;

/// A place in a line. A tab can be part of two things, so columns count too.
#[derive(Debug, Clone, Copy)]
struct Cursor {
    at: usize,
    column: usize,
    /// Where the blanks here end, and in which column, once looked for: a line
    /// can be deep in lists, each of which takes some of its indentation.
    text: Option<(usize, usize)>,
}

impl Cursor {
    fn new(at: usize) -> Self {
        Self {
            at,
            column: 0,
            text: None,
        }
    }

    /// Where the text after the blanks here starts, and how many columns the
    /// blanks take.
    fn indent(&mut self, text: &str, end: usize) -> (usize, usize) {
        let (at, column) = match self.text.filter(|(at, _)| self.at <= *at) {
            Some(known) => known,
            None => {
                let (mut at, mut column) = (self.at, self.column);
                for byte in text[self.at..end].bytes() {
                    match byte {
                        b' ' => column += 1,
                        b'\t' => column += 4 - column % 4,
                        _ => break,
                    }
                    at += 1;
                }
                *self.text.insert((at, column))
            }
        };
        (at, column - self.column)
    }

    /// Goes over at most `columns` of blanks.
    fn skip_blanks(&mut self, text: &str, end: usize, mut columns: usize) {
        while columns > 0 && self.at < end {
            let width = match text.as_bytes()[self.at] {
                b' ' => 1,
                b'\t' => 4 - self.column % 4,
                _ => return,
            };
            self.column += width.min(columns);
            if width <= columns {
                self.at += 1;
            }
            columns -= width.min(columns);
        }
    }

    /// Goes to `at`, `indent` columns of blanks and then marks away.
    fn go_to(&mut self, next: usize, indent: usize, at: usize) {
        self.column += indent + at - next;
        self.at = at;
    }
}

struct Parser<'a> {
    text: &'a str,
    in_html: bool,
    found: Blocks,
    containers: Containers,
    open: Open,
}

impl Parser<'_> {
    /// Where the line at `start` ends, without its line break.
    fn line_end(&self, start: usize) -> usize {
        let end = self.text[start..].find('\n');
        let end = end.map_or(self.text.len(), |n| start + n);
        if end > start && self.text.as_bytes()[end - 1] == b'\r' {
            end - 1
        } else {
            end
        }
    }

    /// The start of the line after the one `at` is in.
    fn next_line(&self, at: usize) -> usize {
        self.text[at..]
            .find('\n')
            .map_or(self.text.len(), |n| at + n + 1)
    }

    /// Goes over what the line at `start` repeats of what it is in, and says in
    /// how many containers it is.
    fn enter(&self, start: usize, end: usize) -> (Cursor, usize) {
        let limit = self.containers.all.len();
        self.containers.enter(limit, self.text, start, end)
    }

    fn add(&mut self, kind: LeafKind, lines: Vec<Range<usize>>) {
        self.found.leaves.push(Leaf { kind, lines });
    }

    /// Ends the open block.
    fn close(&mut self) {
        match std::mem::replace(&mut self.open, Open::None) {
            Open::Paragraph { lines, .. } => self.add(LeafKind::Paragraph, lines),
            Open::Html { lines, .. } => {
                let last = lines.last().map_or(0, |line| line.end);
                self.found.foreign.push(lines[0].start..last);
                self.add(LeafKind::Html, lines);
            }
            Open::Fence { start, .. } => self.found.foreign.push(start..self.text.len()),
            Open::None | Open::Table => {}
        }
    }

    /// Ends the open block and the containers that a line in `depth` of them
    /// is not in.
    fn leave(&mut self, depth: usize) {
        self.close();
        self.containers.truncate(depth);
    }

    /// Reads the line at `start`, and gives where the next one to read starts.
    fn line(&mut self, start: usize) -> usize {
        let end = self.line_end(start);
        let after = self.next_line(start);
        let text = self.text;
        let (mut cursor, mut depth) = self.enter(start, end);
        let inside = depth == self.containers.all.len();
        let (next, indent) = cursor.indent(text, end);
        match &mut self.open {
            // Ends before the line that is not in its quote or list any more.
            Open::Fence { start: from, .. } if !inside => {
                self.found.foreign.push(*from..start);
                self.open = Open::None;
            }
            Open::Fence {
                start: from,
                mark,
                size,
            } => {
                let line = text[next..end].trim_end();
                let closes = indent < 4
                    && run(line.as_bytes(), 0, *mark) >= *size
                    && line.bytes().all(|b| b == *mark);
                if closes {
                    self.found.foreign.push(*from..after);
                    self.open = Open::None;
                }
                return after;
            }
            Open::Html { .. } | Open::Table if !inside => self.close(),
            Open::Html { end: closer, lines } => {
                let ends = closer.is_none()
                    && (next == end || (indent < 4 && math_block_end(text, next).is_some()));
                if !ends {
                    lines.push(cursor.at..end);
                    if contains_end(&text[cursor.at..end], *closer) {
                        self.close();
                    }
                    return after;
                }
                self.close();
            }
            _ => {}
        }
        loop {
            let (next, indent) = cursor.indent(text, end);
            let line = &text[next..end];
            if line.is_empty() {
                self.leave(depth);
                return after;
            }
            if let Some(Container::Item { empty, .. }) = self.containers.all[..depth].last_mut() {
                *empty = false;
            }
            let in_paragraph = matches!(self.open, Open::Paragraph { .. });
            let interrupts = in_paragraph && depth == self.containers.all.len();
            if indent >= 4 {
                if let Open::Paragraph { lines, .. } = &mut self.open {
                    lines.push(next..end);
                } else {
                    self.leave(depth);
                }
                return after;
            }
            if line.starts_with('>') {
                self.leave(depth);
                self.containers.push(Container::Quote);
                cursor.go_to(next, indent, next + 1);
                cursor.skip_blanks(text, end, 1);
                depth += 1;
                continue;
            }
            if let Some(size) = footnote_marker(line) {
                self.leave(depth);
                self.containers.push(Container::Footnote);
                cursor.go_to(next, indent, next + size);
                cursor.skip_blanks(text, end, usize::MAX);
                depth += 1;
                continue;
            }
            let hashes = run(line.as_bytes(), 0, b'#');
            if (1..=6).contains(&hashes)
                && (line.len() == hashes || line[hashes..].starts_with([' ', '\t']))
            {
                self.leave(depth);
                self.add(LeafKind::Line, only(next + hashes..end));
                return after;
            }
            if let Some((mark, size)) = fence(line) {
                self.leave(depth);
                self.open = Open::Fence { start, mark, size };
                return after;
            }
            if !self.in_html
                && let Some(closer) = html_block(line, interrupts)
            {
                self.leave(depth);
                self.open = Open::Html {
                    end: closer,
                    lines: only(cursor.at..end),
                };
                if contains_end(line, closer) {
                    self.close();
                }
                return after;
            }
            if interrupts && is_underline(line) {
                // Under definitions alone, there is nothing to be a heading.
                if let Open::Paragraph { lines, definitions } = &mut self.open
                    && definitions.are_all(text, lines)
                {
                    lines.push(next..end);
                } else {
                    self.close();
                }
                return after;
            }
            if is_rule(line) {
                self.leave(depth);
                return after;
            }
            if let Some(closed) = math_block_end(text, next) {
                self.leave(depth);
                self.found.foreign.push(next..closed);
                return self.next_line(closed);
            }
            if let Some(marker) = item_marker(line, interrupts) {
                self.leave(depth);
                cursor.go_to(next, indent, next + marker);
                let (content, blanks) = cursor.indent(text, end);
                let empty = content == end;
                // More blanks than that start code in the item.
                let blanks = if empty || blanks > 4 { 1 } else { blanks };
                cursor.skip_blanks(text, end, blanks);
                self.containers.push(Container::Item {
                    width: indent + marker + blanks,
                    empty,
                });
                depth += 1;
                continue;
            }
            if !in_paragraph || interrupts {
                if in_paragraph || !matches!(self.open, Open::Table) {
                    if self.is_table_head(line, after, depth) {
                        self.leave(depth);
                        self.add_cells(next, end);
                        self.open = Open::Table;
                        return self.next_line(after);
                    }
                } else {
                    self.add_cells(next, end);
                    return after;
                }
            }
            let starts_comment =
                next == start && line.starts_with("%%") && !line[2..].contains("%%");
            if let Open::Paragraph { lines, definitions } = &mut self.open
                && !(starts_comment && definitions.are_all(text, lines))
            {
                lines.push(next..end);
                return after;
            }
            let mut from = next;
            let mut to = end;
            if starts_comment {
                // A comment over several lines, whatever blocks it has. The
                // text after it, if any, is a paragraph.
                let closed = text[next + 2..].find("%%");
                let hidden = closed.map_or(text.len(), |at| next + 2 + at + 2);
                self.found.foreign.push(next..hidden);
                if closed.is_none() {
                    self.leave(depth);
                    return text.len();
                }
                from = hidden;
                to = self.line_end(from);
                if text[from..to].trim().is_empty() {
                    // It counts as a blank line.
                    let (_, depth) = self.enter(to, to);
                    self.leave(depth);
                    return self.next_line(from);
                }
            }
            self.leave(depth);
            self.open = Open::Paragraph {
                lines: only(from..to),
                definitions: Definitions::default(),
            };
            return self.next_line(from);
        }
    }

    /// Whether `line`, in `depth` containers, is the first row of a table: the
    /// line of dashes at `below` has as many columns.
    fn is_table_head(&self, line: &str, below: usize, depth: usize) -> bool {
        if below >= self.text.len() {
            return false;
        }
        let end = self.line_end(below);
        let (mut cursor, inside) = self.containers.enter(depth, self.text, below, end);
        let (next, indent) = cursor.indent(self.text, end);
        let columns = delimited_columns(&self.text[next..end]);
        inside == depth && indent < 4 && columns > 0 && columns == cells(line).count()
    }

    /// Adds the cells of the row from `start` to `end`. A `[[Ideas|text]]` whose
    /// bar should have a `\` before it is cut in two cells, but is still read as
    /// the link that was meant: a rename would break it without a word.
    fn add_cells(&mut self, start: usize, end: usize) {
        let row = &self.text[start..end];
        // Where the cells of one that is cut start, and the last `[[` in them.
        let mut cut: Option<usize> = None;
        let mut opened: Option<usize> = None;
        // The first `]]` after that, or the end of the row.
        let mut close: Option<usize> = None;
        for cell in cells(row) {
            let from = cut.unwrap_or(cell.start);
            opened = match row[cell.clone()].rfind("[[") {
                Some(at) => Some(cell.start + at),
                None => opened.filter(|_| cut.is_some()),
            };
            let close = opened.map(|open| match close {
                Some(known) if known >= open => known,
                _ => {
                    let found = row[open..].find("]]").map_or(row.len(), |at| open + at);
                    *close.insert(found)
                }
            });
            if close.is_some_and(|close| close > cell.end && close < row.len()) {
                cut = Some(from);
            } else {
                cut = None;
                self.add(LeafKind::Line, only(start + from..start + cell.end));
            }
        }
    }
}

/// The lines of a block that has one so far.
fn only(line: Range<usize>) -> Vec<Range<usize>> {
    std::iter::once(line).collect()
}

/// Whether a paragraph is only definitions so far, which can be asked after
/// every line of it.
#[derive(Debug, Default)]
struct Definitions {
    /// The paragraph, up to where it was last asked.
    text: String,
    lines: usize,
    /// Where the first one starts that later lines may still change.
    from: usize,
    /// Its title, when that is still open.
    title: Option<OpenTitle>,
    /// Whether there is something else in it.
    has_text: bool,
}

#[derive(Debug, Clone, Copy)]
struct OpenTitle {
    /// Where the destination before it ends.
    after: usize,
    closer: u8,
    /// Where to look for its end from.
    seen: usize,
}

impl Definitions {
    /// Whether `lines` are all definitions, so that no text goes on after them.
    fn are_all(&mut self, text: &str, lines: &[Range<usize>]) -> bool {
        if self.has_text {
            return false;
        }
        for line in &lines[self.lines..] {
            if self.lines > 0 {
                self.text.push('\n');
            }
            self.text.push_str(&text[line.clone()]);
            self.lines += 1;
        }
        // One that a title could still be added to is read again next time.
        let mut at = self.from;
        while at < self.text.len() {
            let Some(end) = self.one_from(at) else {
                return false;
            };
            at = end;
        }
        true
    }

    /// The end of the definition at `at`.
    fn one_from(&mut self, at: usize) -> Option<usize> {
        let text = &self.text;
        let length = text.len();
        let first = at == self.from;
        let mut title = self.title.filter(|_| first);
        if title.is_none() {
            let Some(start) = DefinitionStart::at(text, at) else {
                // A label goes on after a `\` at the end of a line.
                self.has_text |= first && !text.ends_with('\\');
                return None;
            };
            if start.destination == length {
                return None;
            }
            let dest = Ahead::new(line_from(text, start.destination)).destination(0);
            let dest =
                dest.map(|dest| start.destination + dest.start..start.destination + dest.end);
            let Some(after) = dest.and_then(|dest| start.after(text, &dest)) else {
                self.has_text |= first;
                return None;
            };
            let place = title_place(text, after);
            let closer = place.and_then(|at| title_closer(*text.as_bytes().get(at)?));
            title = place.zip(closer).map(|(place, closer)| OpenTitle {
                after,
                closer,
                seen: place + 1,
            });
            if title.is_none() {
                let end = blank_line_end(text, after);
                self.has_text |= first && end.is_none();
                // The next line, that is not there yet, may be its title.
                let is_whole = place.unwrap_or(after) < length;
                if first && let Some(end) = end.filter(|end| is_whole && *end < length) {
                    self.from = end;
                }
                return end;
            }
        }
        let mut open = title?;
        while open.seen < length && text.as_bytes()[open.seen] != open.closer {
            open.seen += if text.as_bytes()[open.seen] == b'\\' {
                2
            } else {
                1
            };
        }
        let without = blank_line_end(text, open.after);
        if open.seen >= length {
            // It may still be closed.
            if first {
                self.title = Some(open);
            }
            return without;
        }
        let end = blank_line_end(text, open.seen + 1).or(without);
        if first {
            self.has_text |= end.is_none();
            // Where the next one starts is not known at the end of the text.
            match end.filter(|end| *end < length) {
                Some(end) => (self.from, self.title) = (end, None),
                None => self.title = Some(open),
            }
        }
        end
    }
}

/// The rest of the line that `at` is in.
fn line_from(text: &str, at: usize) -> &str {
    let rest = &text[at..];
    rest.find('\n').map_or(rest, |end| &rest[..end])
}

/// The mark and the length of the fence that `line` opens.
fn fence(line: &str) -> Option<(u8, usize)> {
    let mark = *line.as_bytes().first()?;
    let size = run(line.as_bytes(), 0, mark);
    let opens = matches!(mark, b'`' | b'~') && size >= 3;
    (opens && (mark == b'~' || !line[size..].contains('`'))).then_some((mark, size))
}

/// The length of the `[^name]:` that starts a footnote's text.
fn footnote_marker(line: &str) -> Option<usize> {
    let name = line.strip_prefix("[^")?;
    let mut escaped = false;
    let end = name.find(|c: char| {
        let ends = !escaped && matches!(c, '[' | ']') || c.is_whitespace();
        escaped = !escaped && c == '\\';
        ends
    })?;
    (end > 0 && name[end..].starts_with("]:")).then_some(end + 4)
}

/// Whether `line` makes the text above it a heading.
fn is_underline(line: &str) -> bool {
    let line = line.trim_end();
    ['=', '-']
        .iter()
        .any(|mark| line.chars().all(|c| c == *mark))
}

/// Whether `line` is a rule: three or more `*`, `-` or `_`.
fn is_rule(line: &str) -> bool {
    let mut marks = line.bytes().filter(|b| !b.is_ascii_whitespace());
    let Some(first @ (b'*' | b'-' | b'_')) = marks.next() else {
        return false;
    };
    let mut others = 0;
    marks.all(|mark| {
        others += 1;
        mark == first
    }) && others >= 2
}

/// The length of the marker of the list item that `line` starts. Right under
/// text, which it `interrupts`, only one with text of its own does, whose
/// number, if any, is 1.
fn item_marker(line: &str, interrupts: bool) -> Option<usize> {
    let bytes = line.as_bytes();
    let digits = bytes.iter().take_while(|b| b.is_ascii_digit()).count();
    let marks: &[u8] = match digits {
        0 => b"-*+",
        1..=9 => b".)",
        _ => return None,
    };
    if !marks.contains(bytes.get(digits)?) {
        return None;
    }
    let rest = &line[digits + 1..];
    let separated = rest.is_empty() || rest.starts_with([' ', '\t']);
    let starts_list = !rest.trim().is_empty() && matches!(&line[..digits], "" | "1");
    (separated && (!interrupts || starts_list)).then_some(digits + 1)
}

/// How many columns the table has whose line of dashes `line` is, or 0 when it
/// is another line.
fn delimited_columns(line: &str) -> usize {
    let line = line.trim();
    let of_dashes = |cell: &str| {
        let cell = cell.trim();
        let cell = cell.strip_prefix(':').unwrap_or(cell);
        let cell = cell.strip_suffix(':').unwrap_or(cell);
        !cell.is_empty() && cell.bytes().all(|b| b == b'-')
    };
    let inner = line.strip_prefix('|').unwrap_or(line);
    let inner = inner.strip_suffix('|').unwrap_or(inner);
    if line.contains(['|', ':']) && inner.split('|').all(of_dashes) {
        inner.split('|').count()
    } else {
        0
    }
}

/// The cells of `line` as the row of a table. The bars at its ends have no cell
/// outside them.
fn cells(line: &str) -> impl Iterator<Item = Range<usize>> {
    let row = line.trim_end();
    let mut bars = Vec::new();
    let mut from = usize::from(row.starts_with('|'));
    let mut i = from;
    while i < row.len() {
        match row.as_bytes()[i] {
            b'\\' if matches!(row.as_bytes().get(i + 1), Some(b'\\' | b'|')) => i += 1,
            b'|' => {
                bars.push(from..i);
                from = i + 1;
            }
            _ => {}
        }
        i += 1;
    }
    if from < row.len() {
        bars.push(from..row.len());
    }
    bars.into_iter()
}

/// The tags whose HTML goes on until one of them ends, over blank lines.
const RAW: &[&str] = &["pre", "script", "style", "textarea"];

/// The tags that start a block of HTML wherever they start a line, by
/// CommonMark. Any other tag only does when it is alone on its line.
const HTML_BLOCKS: &[&str] = &[
    "address",
    "article",
    "aside",
    "base",
    "basefont",
    "blockquote",
    "body",
    "caption",
    "center",
    "col",
    "colgroup",
    "dd",
    "details",
    "dialog",
    "dir",
    "div",
    "dl",
    "dt",
    "fieldset",
    "figcaption",
    "figure",
    "footer",
    "form",
    "frame",
    "frameset",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "head",
    "header",
    "hr",
    "html",
    "iframe",
    "legend",
    "li",
    "link",
    "main",
    "menu",
    "menuitem",
    "nav",
    "noframes",
    "ol",
    "optgroup",
    "option",
    "p",
    "param",
    "search",
    "section",
    "summary",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "thead",
    "title",
    "tr",
    "track",
    "ul",
];

/// What ends the block of HTML that `line` starts, when it starts one: not any
/// tag does right under text, which it `interrupts`.
fn html_block(line: &str, interrupts: bool) -> Option<HtmlEnd> {
    let rest = line.strip_prefix('<')?;
    if rest.starts_with("!--") {
        return Some(Some(&["-->"]));
    }
    if rest.starts_with('?') {
        return Some(Some(&["?>"]));
    }
    if rest.starts_with("![CDATA[") {
        return Some(Some(&["]]>"]));
    }
    if let Some(name) = rest.strip_prefix('!') {
        return name
            .starts_with(|c: char| c.is_ascii_alphabetic())
            .then_some(Some(&[">"]));
    }
    let name = rest.strip_prefix('/').unwrap_or(rest);
    let closes = name.len() < rest.len();
    let end = name.find(|c: char| !c.is_ascii_alphanumeric() && c != '-');
    let (name, after) = name.split_at(end.unwrap_or(name.len()));
    let is_one_of = |tags: &[&str]| tags.iter().any(|tag| tag.eq_ignore_ascii_case(name));
    let ended = after.is_empty() || after.starts_with([' ', '\t', '>']);
    if is_one_of(RAW) && !closes && ended {
        return Some(Some(&["</pre>", "</script>", "</style>", "</textarea>"]));
    }
    if is_one_of(HTML_BLOCKS) && (ended || after.starts_with("/>")) {
        return Some(None);
    }
    let alone = !interrupts
        && (closes || !is_one_of(RAW))
        && tag(line, 0, &mut HashSet::new()).is_some_and(|tag| line[tag.end..].trim().is_empty());
    alone.then_some(None)
}

/// Whether `line` has what ends its block of HTML.
fn contains_end(line: &str, end: HtmlEnd) -> bool {
    end.is_some_and(|marks| {
        let line = line.to_ascii_lowercase();
        marks
            .iter()
            .any(|mark| line.contains(&mark.to_ascii_lowercase()))
    })
}

/// A tag of HTML, from its `<` on.
#[derive(Debug)]
pub(crate) struct Tag {
    pub end: usize,
    /// Where the names of its attributes with a value are, and the values,
    /// inside their quotes.
    pub attributes: Vec<(Range<usize>, Range<usize>)>,
}

/// The tag that opens at `at`, as CommonMark reads one in a text. No tag goes on
/// with the attributes that start at `dead_ends`, which this adds to.
pub(crate) fn tag(text: &str, at: usize, dead_ends: &mut HashSet<usize>) -> Option<Tag> {
    let mut passed = Vec::new();
    let tag = read_tag(text, at, dead_ends, &mut passed);
    if tag.is_none() {
        dead_ends.extend(passed);
    }
    tag
}

/// [`tag`], noting where each attribute it `passed` ends.
fn read_tag(
    text: &str,
    at: usize,
    dead_ends: &HashSet<usize>,
    passed: &mut Vec<usize>,
) -> Option<Tag> {
    let bytes = text.as_bytes();
    let blanks = |mut i: usize| {
        while matches!(bytes.get(i), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            i += 1;
        }
        i
    };
    let while_in = |mut i: usize, allowed: &dyn Fn(u8) -> bool| {
        while bytes.get(i).is_some_and(|b| allowed(*b)) {
            i += 1;
        }
        i
    };
    let mut attributes = Vec::new();
    let closes = bytes.get(at + 1) == Some(&b'/');
    let name = at + 1 + usize::from(closes);
    if !bytes.get(name).is_some_and(u8::is_ascii_alphabetic) {
        return None;
    }
    let mut i = while_in(name, &|b| b.is_ascii_alphanumeric() || b == b'-');
    loop {
        let next = blanks(i);
        match bytes.get(next)? {
            b'>' => {
                return Some(Tag {
                    end: next + 1,
                    attributes,
                });
            }
            b'/' if !closes && bytes.get(next + 1) == Some(&b'>') => {
                return Some(Tag {
                    end: next + 2,
                    attributes,
                });
            }
            b if !closes && next > i && (b.is_ascii_alphabetic() || matches!(b, b'_' | b':')) => {}
            _ => return None,
        }
        i = while_in(next, &|b| {
            b.is_ascii_alphanumeric() || matches!(b, b'_' | b':' | b'.' | b'-')
        });
        let name = next..i;
        let equals = blanks(i);
        if bytes.get(equals) != Some(&b'=') {
            continue;
        }
        let from = blanks(equals + 1);
        let value = match bytes.get(from)? {
            quote @ (b'"' | b'\'') => {
                let length = bytes[from + 1..].iter().position(|b| b == quote)?;
                i = from + 1 + length + 1;
                from + 1..i - 1
            }
            _ => {
                i = while_in(from, &|b| {
                    !b.is_ascii_whitespace() && !b"\"'<=>`".contains(&b)
                });
                if i == from {
                    return None;
                }
                from..i
            }
        };
        attributes.push((name, value));
        if dead_ends.contains(&i) {
            return None;
        }
        passed.push(i);
    }
}

/// Where the HTML in a text that opens at `at` ends: a tag, a comment, a
/// declaration, an instruction or CDATA.
pub(crate) fn inline_html_end(text: &str, at: usize, ahead: &mut Ahead) -> Option<usize> {
    let rest = &text[at..];
    if rest.starts_with("<!--") {
        // `<!-->` and `<!--->` are whole comments.
        return ahead.end_of("-->", at + 2);
    }
    if rest.starts_with("<?") {
        return ahead.end_of("?>", at + 2);
    }
    if rest.starts_with("<![CDATA[") {
        return ahead.end_of("]]>", at + 9);
    }
    if let Some(name) = rest.strip_prefix("<!") {
        return name
            .starts_with(|c: char| c.is_ascii_alphabetic())
            .then(|| ahead.end_of(">", at + 2))?;
    }
    tag(text, at, ahead.not_in_tags()).map(|tag| tag.end)
}
