//! Changes some of the properties in a header's YAML and leaves the rest of
//! its text alone: comments, order, quoting and spacing. A comment is never
//! lost, even one inside what is removed: it stays on a line of its own.
//!
//! The text is cut at the places the YAML parser reports, and the result is
//! read back before it is used, so YAML this cannot cut safely (an anchor
//! another entry uses, say) is refused rather than damaged.

use std::collections::{HashMap, HashSet};
use std::ops::Range;

use serde_saphyr::FlowSeq;
use serde_saphyr::granit_parser::{Event, Parser, ScalarStyle, StructureStyle};

use crate::properties::{Properties, Value};

/// `yaml`, which reads as `old`, edited to read as `new`, in its order too: a
/// property that is elsewhere in it moves with its text and its comments.
/// `eol` ends the lines it adds. `None` when no edit keeps everything the text
/// holds.
pub(crate) fn edit(yaml: &str, old: &Properties, new: &Properties, eol: &str) -> Option<String> {
    let layout = Layout::read(yaml)?;
    let reads_as_new = |text: &str| -> Option<bool> {
        let read = entries_of(text)?;
        let same_values = read.len() == new.entries().count()
            && read
                .iter()
                .zip(new.entries())
                .all(|((key, value), (name, wanted))| key == name && same(value, wanted));
        Some(same_values && comments(text)? == comments(yaml)?)
    };
    for by_item in [true, false] {
        if let Some(edited) = layout.edit(yaml, old, new, eol, by_item)
            && let Some(edited) = arrange(edited, new)
            && reads_as_new(&edited) == Some(true)
        {
            return Some(edited);
        }
    }
    let kept = old.entries().filter(|(key, _)| new.get(key).is_some());
    let added = new.entries().filter(|(key, _)| old.get(key).is_none());
    let moved = !kept
        .chain(added)
        .map(|(key, _)| key)
        .eq(new.entries().map(|(key, _)| key));
    // Written from scratch, plain YAML loses only its layout. A move is of the
    // text, so it is no reason to lose that.
    if moved || !layout.comments.is_empty() || layout.has_references {
        return None;
    }
    let mut fresh = String::new();
    for (key, value) in new.entries() {
        fresh += &entry(key, value, "", eol)?;
    }
    Some(fresh)
}

/// The keys and values in `yaml`, in order.
fn entries_of(yaml: &str) -> Option<Vec<(String, Value)>> {
    match serde_saphyr::from_str::<Value>(yaml).ok()? {
        Value::Null => Some(Vec::new()),
        Value::Map(entries) => Some(entries),
        _ => None,
    }
}

/// `yaml`, which has the keys of `new`, with its entries in the order of
/// `new`. As few as possible move, each with the comments right above it.
/// Comments and blank lines that stand alone stay between the others.
fn arrange(yaml: String, new: &Properties) -> Option<String> {
    let read = entries_of(&yaml)?;
    if read
        .iter()
        .map(|(key, _)| key.as_str())
        .eq(new.entries().map(|(key, _)| key))
    {
        return Some(yaml);
    }
    let layout = Layout::read(&yaml)?;
    if !layout.editable || layout.entries.len() != read.len() {
        return None;
    }
    let places: HashMap<&str, usize> = read.iter().map(|(key, _)| key.as_str()).zip(0..).collect();
    // Where the entries that `new` lists are now.
    let order = new
        .entries()
        .map(|(key, _)| places.get(key).copied())
        .collect::<Option<Vec<_>>>()?;
    let blocks = layout.blocks(&yaml)?;
    let stays = in_order(&order);

    // Each entry that stays is followed by those that move behind it, and the
    // text up to the next one. Those before the first go in front of it.
    let mut inserts: HashMap<usize, String> = HashMap::new();
    let mut waiting = String::new();
    let mut last = None;
    for &at in &order {
        if stays[at] {
            inserts.insert(blocks[at].start, std::mem::take(&mut waiting));
            last = Some(at);
        } else {
            waiting += &yaml[blocks[at].clone()];
        }
    }
    let mut cuts: Vec<Cut> = inserts
        .into_iter()
        .map(|(place, text)| (place..place, text))
        .collect();
    let end = blocks[last?].end;
    cuts.push((end..end, waiting));
    cuts.extend(
        blocks
            .into_iter()
            .zip(stays)
            .filter(|(_, stays)| !stays)
            .map(|(block, _)| (block, String::new())),
    );
    apply(&yaml, cuts)
}

/// Which of the numbers in `order` (0 and up, each once) can stay for the
/// fewest others to move: the longest run of them that already goes up.
fn in_order(order: &[usize]) -> Vec<bool> {
    // The last place of the best run of each length, and what comes before it.
    let mut ends: Vec<usize> = Vec::new();
    let mut before = vec![None; order.len()];
    for (place, number) in order.iter().enumerate() {
        let length = ends.partition_point(|&end| order[end] < *number);
        before[place] = length.checked_sub(1).map(|shorter| ends[shorter]);
        match ends.get_mut(length) {
            Some(end) => *end = place,
            None => ends.push(place),
        }
    }
    let mut stays = vec![false; order.len()];
    let mut place = ends.last().copied();
    while let Some(at) = place {
        stays[order[at]] = true;
        place = before[at];
    }
    stays
}

/// Whether two values are one to the panel, which holds numbers as
/// JavaScript does: `4.0` is 4, large numbers are rounded, and a
/// mapping's number-like keys come first.
pub(crate) fn same(a: &Value, b: &Value) -> bool {
    #[allow(clippy::cast_precision_loss)]
    fn number(value: &Value) -> Option<f64> {
        match value {
            Value::Integer(value) => Some(*value as f64),
            Value::Float(value) => Some(*value),
            _ => None,
        }
    }
    match (a, b) {
        (Value::List(a), Value::List(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b))
        }
        (Value::Map(a), Value::Map(b)) => {
            a.len() == b.len()
                && a.iter()
                    .all(|(key, a)| b.iter().any(|(name, b)| name == key && same(a, b)))
        }
        _ => a == b || number(a).is_some_and(|a| number(b) == Some(a)),
    }
}

/// The comments in `yaml`, sorted.
fn comments(yaml: &str) -> Option<Vec<&str>> {
    let mut found = Vec::new();
    for next in Parser::new_from_str(yaml) {
        let (event, span) = next.ok()?;
        if matches!(event, Event::Comment(..)) {
            found.push(span.slice(yaml)?.trim_end());
        }
    }
    found.sort_unstable();
    Some(found)
}

/// A top-level `key: value`.
struct Entry {
    /// Start of the key's line.
    line: usize,
    /// Just past the `:`.
    colon: usize,
    value: Node,
}

struct Node {
    /// Empty just past the colon when nothing is written.
    range: Range<usize>,
    kind: Kind,
}

enum Kind {
    Scalar,
    /// The ranges of a list's items.
    List {
        flow: bool,
        items: Vec<Range<usize>>,
    },
    Other,
}

struct Layout {
    /// What the top-level keys are indented with.
    indent: String,
    entries: Vec<Entry>,
    comments: Vec<Range<usize>>,
    /// Where texts end that keep the blank lines after them (`|+`).
    kept_blanks: Vec<usize>,
    /// Anchors, aliases or tags, which reading and writing would drop.
    has_references: bool,
    /// One block mapping, or nothing: what can be cut entry by entry.
    editable: bool,
}

type Events<'a> = std::iter::Peekable<std::vec::IntoIter<(Event<'a>, Range<usize>)>>;

impl Layout {
    fn read(yaml: &str) -> Option<Self> {
        let mut layout = Self {
            indent: String::new(),
            entries: Vec::new(),
            comments: Vec::new(),
            kept_blanks: Vec::new(),
            has_references: false,
            editable: true,
        };
        let mut events = Vec::new();
        for next in Parser::new_from_str(yaml) {
            let (event, span) = next.ok()?;
            let range = span.byte_range()?;
            if let Event::Scalar(text, ScalarStyle::Literal | ScalarStyle::Folded, ..) = &event
                && (text.ends_with("\n\n") || text == "\n")
            {
                layout.kept_blanks.push(range.end);
            }
            match &event {
                Event::Comment(..) => {
                    layout.comments.push(range);
                    continue;
                }
                Event::Alias(_) => layout.has_references = true,
                Event::Scalar(_, _, anchor, tag)
                | Event::SequenceStart(_, anchor, tag)
                | Event::MappingStart(_, anchor, tag) => {
                    layout.has_references |= *anchor != 0 || tag.is_some();
                }
                _ => {}
            }
            events.push((event, range));
        }
        let mut events = events.into_iter().peekable();
        while events
            .next_if(|(event, _)| matches!(event, Event::StreamStart | Event::DocumentStart(..)))
            .is_some()
        {}
        match events.next() {
            Some((Event::MappingStart(StructureStyle::Block, ..), _)) => {
                layout.editable = layout.read_entries(yaml, &mut events).is_some();
            }
            None | Some((Event::StreamEnd | Event::DocumentEnd, _)) => {}
            Some(_) => layout.editable = false,
        }
        Some(layout)
    }

    fn read_entries(&mut self, yaml: &str, events: &mut Events<'_>) -> Option<()> {
        loop {
            let (event, key) = events.next()?;
            let name = match event {
                Event::MappingEnd => return Some(()),
                Event::Scalar(name, ..) => name,
                _ => return None,
            };
            let line = line_start(yaml, key.start);
            let indent = yaml.get(line..key.start)?;
            // An explicit `? key`, an anchored key and a merge are left alone.
            if !indent.trim().is_empty() || name == "<<" {
                return None;
            }
            indent.clone_into(&mut self.indent);
            let after = yaml.get(key.end..)?;
            let colon = yaml.len() - after.trim_start().strip_prefix(':')?.len();
            let mut value = node(yaml, events)?;
            match value.kind {
                Kind::Scalar if value.range.is_empty() => value.range = colon..colon,
                // The parser starts an unindented list after its first dash.
                Kind::List { flow: false, .. } => value.range.start = colon,
                _ => {}
            }
            self.entries.push(Entry { line, colon, value });
        }
    }

    fn edit(
        &self,
        yaml: &str,
        old: &Properties,
        new: &Properties,
        eol: &str,
        by_item: bool,
    ) -> Option<String> {
        if !self.editable || self.entries.len() != old.entries().count() {
            return None;
        }
        let mut cuts = Vec::new();
        for (at, (key, before)) in self.entries.iter().zip(old.entries()) {
            match new.get(key) {
                None => cuts.push(self.remove_lines(yaml, at.line, at.value.range.end, eol)),
                Some(value) if same(before, value) => {}
                Some(value) => {
                    let items = if by_item {
                        self.change_items(yaml, &at.value, before, value, eol)
                    } else {
                        None
                    };
                    match items {
                        Some(items) => cuts.extend(items),
                        None => cuts.extend(self.replace_value(yaml, at, value, eol)?),
                    }
                }
            }
        }
        for (key, value) in new.entries() {
            if old.get(key).is_none() {
                cuts.push((
                    yaml.len()..yaml.len(),
                    entry(key, value, &self.indent, eol)?,
                ));
            }
        }
        apply(yaml, cuts)
    }

    /// The lines of each entry: its own, the comments right above it and those
    /// right below that are indented as what it holds is.
    fn blocks(&self, yaml: &str) -> Option<Vec<Range<usize>>> {
        // The lines that hold a comment and nothing else.
        let comment_lines: HashSet<usize> = self
            .comments
            .iter()
            .map(|comment| line_start(yaml, comment.start)..comment.start)
            .filter(|before| yaml[before.clone()].trim().is_empty())
            .map(|before| before.start)
            .collect();
        let mut blocks: Vec<Range<usize>> = Vec::new();
        let mut above = 0;
        for (index, entry) in self.entries.iter().enumerate() {
            let mut start = entry.line;
            while start > above {
                let line = line_start(yaml, start - 1);
                if line < above || !comment_lines.contains(&line) {
                    break;
                }
                start = line;
            }
            let next = self.entries.get(index + 1).map(|next| next.line);
            let mut end = next_line(yaml, entry.value.range.end);
            if let Some(&blanks) = self
                .kept_blanks
                .iter()
                .rfind(|&&at| at > entry.line && next.is_none_or(|next| at <= next))
            {
                end = end.max(blanks);
            }
            while comment_lines.contains(&end) {
                let line = &yaml[end..];
                if line.len() - line.trim_start().len() <= self.indent.len() {
                    break;
                }
                end = next_line(yaml, end);
            }
            // Only whole lines can move, of one entry each.
            if start < above || !yaml[..end].ends_with('\n') {
                return None;
            }
            blocks.push(start..end);
            above = end;
        }
        Some(blocks)
    }

    /// The comments inside `range`, each on a line of its own.
    fn comment_lines(&self, yaml: &str, range: &Range<usize>, indent: &str, eol: &str) -> String {
        self.comments
            .iter()
            .filter(|at| range.contains(&at.start))
            .map(|at| format!("{indent}{}{eol}", yaml[at.clone()].trim_end()))
            .collect()
    }

    /// Removes the lines from the one starting at `line` to the one `end` is
    /// on, but for their comments.
    fn remove_lines(&self, yaml: &str, line: usize, end: usize, eol: &str) -> Cut {
        let range = line..next_line(yaml, end);
        let first = &yaml[range.clone()];
        let indent = &first[..first.len() - first.trim_start().len()];
        let comments = self.comment_lines(yaml, &range, indent, eol);
        (range, comments)
    }

    /// Replaces a whole value. Comments that were inside it, or that a value
    /// of several lines would run into, go above the entry.
    fn replace_value(&self, yaml: &str, at: &Entry, value: &Value, eol: &str) -> Option<Vec<Cut>> {
        let range = &at.value.range;
        let text = value_text(value, &self.indent, eol)?;
        let inline = !yaml[at.colon..range.start].contains('\n');
        if matches!(at.value.kind, Kind::Scalar) && inline && !text.contains('\n') {
            // What is before the value, such as extra spaces, stays; the
            // comments inside a block scalar's first line do not fit after.
            if !self.comments.iter().any(|c| range.contains(&c.start)) {
                // A tag or an anchor before the value is not cut with it.
                let before = &yaml[at.colon..range.start];
                if matches!(value, Value::Null) && before.trim().is_empty() {
                    return Some(vec![(at.colon..range.end, String::new())]);
                }
                let quote = match value {
                    Value::String(date) if is_date(date) => yaml[range.clone()]
                        .get(..1)
                        .filter(|quote| matches!(*quote, "'" | "\""))
                        .unwrap_or_default(),
                    _ => "",
                };
                let space = if range.start == at.colon { " " } else { "" };
                let text = format!("{space}{quote}{}{quote}", text.trim_start());
                return Some(vec![(range.clone(), text)]);
            }
        }
        let mut replaced = at.colon..range.end;
        if text.contains('\n') {
            replaced.end = line_end(yaml, range.end);
        }
        let comments = self.comment_lines(yaml, &replaced, &self.indent, eol);
        Some(vec![(at.line..at.line, comments), (replaced, text)])
    }

    /// Changes a list item by item, so the items that stay keep their text.
    fn change_items(
        &self,
        yaml: &str,
        node: &Node,
        old: &Value,
        new: &Value,
        eol: &str,
    ) -> Option<Vec<Cut>> {
        let (Kind::List { flow, items }, Value::List(old), Value::List(new)) =
            (&node.kind, old, new)
        else {
            return None;
        };
        if items.len() != old.len() || items.iter().any(Range::is_empty) {
            return None;
        }
        let steps = steps(old, new);
        if *flow {
            let commented = self
                .comments
                .iter()
                .any(|comment| node.range.contains(&comment.start));
            if commented {
                return None;
            }
            return Some(vec![(
                node.range.clone(),
                flow_list(yaml, &node.range, items, &steps)?,
            )]);
        }
        if new.is_empty() {
            return None;
        }
        // Each item has its own line, `- item`.
        let dashes = items
            .iter()
            .map(|item| {
                let dash = &yaml[line_start(yaml, item.start)..item.start];
                dash.trim().eq("-").then_some(dash)
            })
            .collect::<Option<Vec<_>>>()?;
        let mut cuts = Vec::new();
        // Where the next added item goes: before the first, or after the last
        // one passed.
        let mut place = line_start(yaml, items.first()?.start);
        for step in steps {
            match step {
                Step::Keep(at) => place = next_line(yaml, items[at].end),
                Step::Change(at, value) => {
                    cuts.push((items[at].clone(), item_text(value)?));
                    place = next_line(yaml, items[at].end);
                }
                Step::Remove(at) => {
                    let line = line_start(yaml, items[at].start);
                    cuts.push(self.remove_lines(yaml, line, items[at].end, eol));
                    place = next_line(yaml, items[at].end);
                }
                Step::Add(value) => cuts.push((
                    place..place,
                    format!("{}{}{eol}", dashes[0], item_text(value)?),
                )),
            }
        }
        Some(cuts)
    }
}

/// A flow list's text (`[a, b]`) after `steps`.
fn flow_list(
    yaml: &str,
    range: &Range<usize>,
    items: &[Range<usize>],
    steps: &[Step<'_>],
) -> Option<String> {
    let (Some(first), Some(last)) = (items.first(), items.last()) else {
        let added = steps
            .iter()
            .map(|step| step.text(yaml, items))
            .collect::<Option<Vec<_>>>()?;
        return Some(format!("[{}]", added.join(", ")));
    };
    let separator = items
        .get(1)
        .map_or(", ", |second| &yaml[first.end..second.start]);
    let mut text = String::new();
    let mut previous: Option<Option<usize>> = None;
    for step in steps {
        let at = match step {
            Step::Keep(at) | Step::Change(at, _) => Some(*at),
            Step::Add(_) => None,
            Step::Remove(_) => continue,
        };
        if let Some(previous) = previous {
            text += match (previous, at) {
                (Some(a), Some(b)) if a + 1 == b => &yaml[items[a].end..items[b].start],
                _ => separator,
            };
        }
        text += &step.text(yaml, items)?;
        previous = Some(at);
    }
    if previous.is_none() {
        return Some("[]".to_owned());
    }
    Some(format!(
        "{}{text}{}",
        &yaml[range.start..first.start],
        &yaml[last.end..range.end]
    ))
}

/// What becomes of a list's items, in order.
enum Step<'a> {
    Keep(usize),
    Change(usize, &'a Value),
    Remove(usize),
    Add(&'a Value),
}

impl Step<'_> {
    fn text(&self, yaml: &str, items: &[Range<usize>]) -> Option<String> {
        match self {
            Self::Keep(at) => Some(yaml[items[*at].clone()].to_owned()),
            Self::Change(_, value) | Self::Add(value) => item_text(value),
            Self::Remove(_) => None,
        }
    }
}

fn steps<'a>(old: &[Value], new: &'a [Value]) -> Vec<Step<'a>> {
    let mut steps = Vec::new();
    let (mut from, mut to) = (0, 0);
    loop {
        // The next old item that is still there, and where.
        let kept = (from..old.len()).find_map(|at| {
            let found = (to..new.len()).find(|&index| same(&old[at], &new[index]))?;
            Some((at, found))
        });
        let (old_end, new_end) = kept.unwrap_or((old.len(), new.len()));
        while from < old_end && to < new_end {
            steps.push(Step::Change(from, &new[to]));
            (from, to) = (from + 1, to + 1);
        }
        steps.extend((from..old_end).map(Step::Remove));
        steps.extend(new[to..new_end].iter().map(Step::Add));
        if kept.is_none() {
            return steps;
        }
        steps.push(Step::Keep(old_end));
        (from, to) = (old_end + 1, new_end + 1);
    }
}

/// A piece of the text and what takes its place.
pub(crate) type Cut = (Range<usize>, String);

pub(crate) fn apply(text: &str, mut cuts: Vec<Cut>) -> Option<String> {
    cuts.sort_by_key(|(range, _)| (range.start, range.end));
    let mut edited = String::new();
    let mut from = 0;
    for (range, replacement) in cuts {
        edited += text.get(from..range.start)?;
        edited += &replacement;
        from = range.end;
    }
    Some(edited + &text[from..])
}

/// The next node. Where it ends is where its last text does: the parser ends
/// a block collection at whatever follows it.
fn node(yaml: &str, events: &mut Events<'_>) -> Option<Node> {
    let (event, range) = events.next()?;
    let mut end = range.end;
    let mut items = Vec::new();
    let kind = match event {
        Event::Scalar(..) => Kind::Scalar,
        Event::Alias(_) => Kind::Other,
        Event::SequenceStart(style, ..) => {
            while !matches!(events.peek()?.0, Event::SequenceEnd) {
                items.push(node(yaml, events)?.range);
            }
            let close = events.next()?.1;
            let flow = matches!(style, StructureStyle::Flow);
            end = if flow { close.end } else { items.last()?.end };
            Kind::List { flow, items }
        }
        Event::MappingStart(style, ..) => {
            while !matches!(events.peek()?.0, Event::MappingEnd) {
                end = end.max(node(yaml, events)?.range.end);
            }
            let close = events.next()?.1;
            if matches!(style, StructureStyle::Flow) {
                end = close.end;
            }
            Kind::Other
        }
        _ => return None,
    };
    // A block scalar's range takes in the line breaks after it.
    let text = yaml.get(range.start..end)?;
    let range = range.start..range.start + text.trim_end().len();
    Some(Node { range, kind })
}

fn line_start(text: &str, at: usize) -> usize {
    text[..at].rfind('\n').map_or(0, |found| found + 1)
}

/// Where the line `at` is on ends, before its line break.
fn line_end(text: &str, at: usize) -> usize {
    let line = text[at..].split('\n').next().unwrap_or_default();
    at + line.strip_suffix('\r').unwrap_or(line).len()
}

fn next_line(text: &str, at: usize) -> usize {
    text[at..]
        .find('\n')
        .map_or(text.len(), |found| at + found + 1)
}

/// Whether `text` has the form of an ISO date (`2026-12-24`) or of a local date
/// and time (`2026-12-24T14:30`, with or without seconds).
pub(crate) fn is_date(text: &str) -> bool {
    const FORM: &[u8] = b"0000-00-00T00:00:00";
    matches!(text.len(), 10 | 16 | 19)
        && text.bytes().zip(FORM).all(|(byte, form)| match form {
            b'0' => byte.is_ascii_digit(),
            _ => byte == *form,
        })
}

/// `key: value` as new YAML lines.
fn entry(key: &str, value: &Value, indent: &str, eol: &str) -> Option<String> {
    let one = Properties::from_entries([(key.to_owned(), value.clone())]);
    let mut yaml = serde_saphyr::to_string(&one).ok()?;
    if let Value::String(date) = value
        && is_date(date)
    {
        // The library quotes dates, as YAML once had a type for them. They are
        // text here either way, and written as people and other apps do.
        yaml = yaml.replace(&format!(": \"{date}\""), &format!(": {date}"));
    }
    Some(
        yaml.lines()
            .map(|line| {
                let indent = if line.is_empty() { "" } else { indent };
                format!("{indent}{line}{eol}")
            })
            .collect(),
    )
}

/// What follows the `:` of a property holding `value`.
fn value_text(value: &Value, indent: &str, eol: &str) -> Option<String> {
    let entry = entry("k", value, indent, eol)?;
    let text = entry.strip_prefix(indent)?.strip_prefix("k:")?;
    Some(text.strip_suffix(eol)?.to_owned())
}

/// `value` as a list item, on one line and safe between `[` and `]`.
pub(crate) fn item_text(value: &Value) -> Option<String> {
    let list = serde_saphyr::to_string(&FlowSeq(vec![value])).ok()?;
    let item = list.trim().strip_prefix('[')?.strip_suffix(']')?.trim();
    (!item.contains('\n')).then(|| item.to_owned())
}
