//! What closes something that opens in a text. A scanner that looks for it from
//! each opening on goes through the rest of the text every time, which takes
//! minutes for a text with thousands of `[`. Here the text is gone through
//! once, the first time that something of a kind is asked for, and every answer
//! after that is looked up.

use std::collections::{HashMap, HashSet};
use std::ops::Range;

use crate::markdown::{line_at, run};

/// The marks of a text that are looked for from many places in it.
pub(crate) struct Ahead<'a> {
    text: &'a str,
    ticks: Option<Runs>,
    dollars: Option<Runs>,
    brackets: Option<Vec<(usize, Option<usize>)>>,
    parentheses: Option<Vec<(usize, usize)>>,
    places: HashMap<Mark, Vec<usize>>,
    /// Where the long runs of blanks that were asked for end.
    blanks: HashMap<usize, usize>,
    /// The ends of HTML that are nowhere in the rest of the text.
    missing: HashSet<&'static str>,
    /// Where the attributes start that no tag can go on with.
    not_in_tags: HashSet<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Mark {
    /// What ends a `<…>`: a `>` or the end of the line.
    Angle,
    Any(u8),
    Unescaped(u8),
}

/// The runs of one character.
struct Runs {
    /// Where each starts and its length, in order.
    all: Vec<(usize, usize)>,
    /// The length of each and where it starts, by length.
    by_size: Vec<(usize, usize)>,
}

impl Runs {
    fn new(bytes: &[u8], byte: u8) -> Self {
        let mut all = Vec::new();
        let mut at = 0;
        while let Some(next) = memchr::memchr(byte, &bytes[at..]) {
            let size = run(bytes, at + next, byte);
            all.push((at + next, size));
            at += next + size;
        }
        let mut by_size: Vec<_> = all.iter().map(|(start, size)| (*size, *start)).collect();
        by_size.sort_unstable();
        Self { all, by_size }
    }

    /// How long the run that `at` is in goes on.
    fn size(&self, at: usize) -> usize {
        let after = self.all.partition_point(|(start, _)| *start <= at);
        let (start, size) = self.all[after - 1];
        start + size - at
    }

    /// The index after the next run as long as the one at `at`.
    fn end_of_same(&self, at: usize) -> Option<usize> {
        let size = self.size(at);
        let next = self
            .by_size
            .partition_point(|found| *found < (size, at + size));
        let (found, start) = *self.by_size.get(next)?;
        (found == size).then_some(start + size)
    }
}

fn is_blank(byte: u8) -> bool {
    matches!(byte, b' ' | b'\t' | b'\n')
}

impl<'a> Ahead<'a> {
    pub fn new(text: &'a str) -> Self {
        Self {
            text,
            ticks: None,
            dollars: None,
            brackets: None,
            parentheses: None,
            places: HashMap::new(),
            blanks: HashMap::new(),
            missing: HashSet::new(),
            not_in_tags: HashSet::new(),
        }
    }

    fn ticks(&mut self) -> &Runs {
        let bytes = self.text.as_bytes();
        self.ticks.get_or_insert_with(|| Runs::new(bytes, b'`'))
    }

    /// The index after the code span that opens at `at` (a run of backticks and
    /// the next run of the same length), or after its backticks alone when it
    /// does not close.
    pub fn code_end(&mut self, at: usize) -> usize {
        let ticks = self.ticks();
        ticks.end_of_same(at).unwrap_or_else(|| at + ticks.size(at))
    }

    /// The index after the display math `$$…$$` opening at `at` in a text, or
    /// after its `$$` alone when nothing closes it, which makes it text.
    pub fn display_math_end(&mut self, at: usize) -> usize {
        let bytes = self.text.as_bytes();
        let dollars = self.dollars.get_or_insert_with(|| Runs::new(bytes, b'$'));
        dollars
            .end_of_same(at)
            .unwrap_or_else(|| at + dollars.size(at))
    }

    /// The `]` of the `[` at `open`, in the same paragraph. One in code, or
    /// after a `\`, is none.
    pub fn closing_bracket(&mut self, open: usize) -> Option<usize> {
        if self.brackets.is_none() {
            self.brackets = Some(self.read_brackets());
        }
        closing_after(self.brackets.as_ref()?, open + 1)
    }

    /// For each mark that brackets are told apart by, the first `]` from it on
    /// that closes a `[` before it. From the end, so that what each has to go
    /// over is known already.
    fn read_brackets(&mut self) -> Vec<(usize, Option<usize>)> {
        let text = self.text;
        let bytes = text.as_bytes();
        let marks = bytes.iter().enumerate().filter(|(at, byte)| match byte {
            b'[' | b']' | b'\\' | b'`' => true,
            b'\n' => line_at(text, at + 1).trim().is_empty(),
            _ => false,
        });
        let mut closings: Vec<(usize, Option<usize>)> = marks.map(|(at, _)| (at, None)).collect();
        for mark in (0..closings.len()).rev() {
            let (at, _) = closings[mark];
            let rest = &closings[mark + 1..];
            closings[mark].1 = match bytes[at] {
                b']' => Some(at),
                b'\n' => None,
                b'\\' => closing_after(rest, at + 2),
                b'`' => {
                    let end = self.ticks().end_of_same(at);
                    closing_after(rest, end.unwrap_or(at + 1))
                }
                _ => closing_after(rest, at + 1).and_then(|close| closing_after(rest, close + 1)),
            };
        }
        closings
    }

    /// Where the destination of a link that starts at `at` is, inside its `<…>`
    /// if it has them. It may be empty.
    pub fn destination(&mut self, at: usize) -> Option<Range<usize>> {
        let bytes = self.text.as_bytes();
        if bytes.get(at) == Some(&b'<') {
            let end = self.next(Mark::Angle, at + 1)?;
            return (bytes[end] == b'>').then_some(at + 1..end);
        }
        let ends = self
            .parentheses
            .get_or_insert_with(|| read_parentheses(bytes));
        Some(at..end_after(ends, bytes, at))
    }

    /// The index after the title that opens at `at`: `"…"`, `'…'` or `(…)`.
    pub fn title_end(&mut self, at: usize) -> Option<usize> {
        let closer = title_closer(*self.text.as_bytes().get(at)?)?;
        Some(self.next(Mark::Unescaped(closer), at + 1)? + 1)
    }

    /// Where the next `byte` from `at` on is.
    pub fn next_byte(&mut self, byte: u8, at: usize) -> Option<usize> {
        self.next(Mark::Any(byte), at)
    }

    fn next(&mut self, mark: Mark, at: usize) -> Option<usize> {
        let bytes = self.text.as_bytes();
        let places = self.places.entry(mark).or_insert_with(|| {
            let mut escaped = false;
            let is_mark = |byte: &u8| {
                let was_escaped = escaped;
                escaped = !was_escaped && *byte == b'\\';
                match mark {
                    Mark::Angle => matches!(byte, b'>' | b'\n'),
                    Mark::Any(wanted) => *byte == wanted,
                    Mark::Unescaped(wanted) => *byte == wanted && !was_escaped,
                }
            };
            let marks = bytes.iter().map(is_mark).enumerate();
            marks.filter(|(_, is)| *is).map(|(at, _)| at).collect()
        });
        let next = places.partition_point(|place| *place < at);
        places.get(next).copied()
    }

    /// The index after the blanks at `at`.
    pub fn after_blanks(&mut self, at: usize) -> usize {
        /// Longer runs are worth being remembered.
        const LONG: usize = 32;
        if let Some(end) = self.blanks.get(&at) {
            return *end;
        }
        let rest = self.text.as_bytes().get(at..).unwrap_or_default();
        let size = rest.iter().take_while(|byte| is_blank(**byte)).count();
        if size > LONG {
            self.blanks.insert(at, at + size);
        }
        at + size
    }

    /// The index after the next `mark` from `at` on. `at` never goes back for
    /// the same mark.
    pub fn end_of(&mut self, mark: &'static str, at: usize) -> Option<usize> {
        if self.missing.contains(mark) {
            return None;
        }
        let found = self.text[at..].find(mark);
        if found.is_none() {
            self.missing.insert(mark);
        }
        Some(at + found? + mark.len())
    }

    /// The attributes that no tag can go on with, for [`tag`].
    ///
    /// [`tag`]: crate::markdown_blocks::tag
    pub fn not_in_tags(&mut self) -> &mut HashSet<usize> {
        &mut self.not_in_tags
    }
}

fn closing_after(closings: &[(usize, Option<usize>)], from: usize) -> Option<usize> {
    let next = closings.partition_point(|(at, _)| *at < from);
    closings.get(next)?.1
}

/// For each mark that ends a destination or may be in one, where one that goes
/// on there ends: at a blank, or at a `)` that closes none in it.
fn read_parentheses(bytes: &[u8]) -> Vec<(usize, usize)> {
    let marks = bytes.iter().enumerate().filter(|(at, byte)| match byte {
        b'(' | b')' | b'\\' => true,
        // The first of a run: see `end_after`.
        byte => is_blank(**byte) && !at.checked_sub(1).is_some_and(|at| is_blank(bytes[at])),
    });
    let mut ends: Vec<(usize, usize)> = marks.map(|(at, _)| (at, at)).collect();
    for mark in (0..ends.len()).rev() {
        let (at, _) = ends[mark];
        let rest = &ends[mark + 1..];
        ends[mark].1 = match bytes[at] {
            // It is on one line, whatever its last character.
            b'\\' if bytes.get(at + 1) == Some(&b'\n') => at + 1,
            b'\\' => end_after(rest, bytes, at + 2),
            b'(' => match end_after(rest, bytes, at + 1) {
                close if bytes.get(close) == Some(&b')') => end_after(rest, bytes, close + 1),
                end => end,
            },
            _ => at,
        };
    }
    ends
}

fn end_after(ends: &[(usize, usize)], bytes: &[u8], from: usize) -> usize {
    if bytes.get(from).is_some_and(|byte| is_blank(*byte)) {
        return from;
    }
    let next = ends.partition_point(|(at, _)| *at < from);
    ends.get(next).map_or(bytes.len(), |(_, end)| *end)
}

/// What closes a title that `opener` opens.
pub(crate) fn title_closer(opener: u8) -> Option<u8> {
    match opener {
        b'(' => Some(b')'),
        b'"' | b'\'' => Some(opener),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::{Ahead, title_closer};
    use crate::markdown::{line_at, run};

    /// What each answer means, looked for from where it is asked, every time.
    fn code_end(bytes: &[u8], at: usize) -> Option<usize> {
        let size = run(bytes, at, b'`');
        let mut i = at + size;
        while i < bytes.len() {
            let found = run(bytes, i, b'`');
            if found == size {
                return Some(i + found);
            }
            i += found.max(1);
        }
        None
    }

    fn closing_bracket(text: &str, open: usize) -> Option<usize> {
        let bytes = text.as_bytes();
        let (mut depth, mut i) = (0, open);
        loop {
            match bytes.get(i)? {
                b'\\' => i += 1,
                b'`' => i = code_end(bytes, i).map_or(i, |end| end - 1),
                b'\n' if line_at(text, i + 1).trim().is_empty() => return None,
                b'[' => depth += 1,
                b']' if depth == 1 => return Some(i),
                b']' => depth -= 1,
                _ => {}
            }
            i += 1;
        }
    }

    fn destination_end(bytes: &[u8], at: usize) -> usize {
        let (mut depth, mut i) = (0, at);
        while let Some(byte) = bytes.get(i) {
            match byte {
                b'\\' if bytes.get(i + 1) != Some(&b'\n') => i += 1,
                b'(' => depth += 1,
                b')' if depth == 0 => break,
                b')' => depth -= 1,
                b' ' | b'\t' | b'\n' => break,
                _ => {}
            }
            i += 1;
        }
        i.min(bytes.len())
    }

    fn title_end(bytes: &[u8], at: usize) -> Option<usize> {
        let closer = title_closer(bytes[at])?;
        let mut i = at + 1;
        while *bytes.get(i)? != closer {
            i += if bytes[i] == b'\\' { 2 } else { 1 };
        }
        Some(i + 1)
    }

    #[test]
    fn an_answer_that_is_looked_up_is_the_one_that_is_found_from_there() {
        const PIECES: &[&str] = &[
            "[", "]", "`", "``", "\\", "\n", "\n\n", " ", "(", ")", "\"", "'", "a", "é",
        ];
        // xorshift, so that a failure comes back.
        let mut state = 88_172_645_463_325_252_u64;
        let mut below = |limit: usize| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            usize::try_from(state % limit as u64).unwrap()
        };
        for _ in 0..5_000 {
            let text: String = (0..below(30)).map(|_| PIECES[below(14)]).collect();
            let bytes = text.as_bytes();
            let mut ahead = Ahead::new(&text);
            for (at, byte) in bytes.iter().enumerate() {
                let asked = format!("{text:?} at {at}");
                match byte {
                    b'[' => {
                        let expected = closing_bracket(&text, at);
                        assert_eq!(ahead.closing_bracket(at), expected, "{asked}");
                    }
                    b'`' => {
                        let expected = code_end(bytes, at);
                        let expected = expected.unwrap_or(at + run(bytes, at, b'`'));
                        assert_eq!(ahead.code_end(at), expected, "{asked}");
                    }
                    b'"' | b'\'' | b'(' => {
                        assert_eq!(ahead.title_end(at), title_end(bytes, at), "{asked}");
                    }
                    _ => {}
                }
                let expected = at..destination_end(bytes, at);
                assert_eq!(ahead.destination(at), Some(expected), "{asked}");
            }
        }
    }
}
