//! The marks in a note's YAML. `{{ title }}` is YAML itself, a mapping in a
//! mapping, so each mark gives way to a word before the YAML is read. What then
//! holds one is written anew; the rest of the text stays as it is.

use std::ops::Range;

use serde_saphyr::granit_parser::{Event, Parser, ScalarStyle, StructureStyle};

use super::{Mark, Problem, TemplateValues, as_text, cut, marks};
use crate::properties::{HeaderFormat, Value, comment_delimiter};
use crate::yaml_edit::{is_date, item_text};

/// `yaml` with its marks filled in; `None` when it has none.
pub(super) fn fill(
    yaml: &str,
    format: HeaderFormat,
    values: &TemplateValues,
) -> Result<Option<String>, Problem> {
    let marks = marks(yaml);
    if marks.is_empty() {
        return Ok(None);
    }
    let words = Words::new(yaml, marks);
    let filled = words.fill(values)?;
    // No mark spans a line, so its lines are those of the template.
    let unreadable = |error: &serde_saphyr::Error, text: &str| {
        let line = error.location().map_or(1, |location| location.line());
        let line = usize::try_from(line).unwrap_or(1);
        let at = text.split_inclusive('\n').take(line.saturating_sub(1));
        let message = error.without_snippet().to_string();
        Problem::at(
            at.map(str::len).sum(),
            format!("the properties can't be read ({message})"),
        )
    };
    match serde_saphyr::from_str::<Value>(&filled) {
        Ok(Value::Map(_) | Value::Null) => {}
        Ok(_) => return Err(Problem::at(0, "the properties are not keys and values")),
        Err(error) => return Err(unreadable(&error, yaml)),
    }
    if format == HeaderFormat::Typst
        && let Some(delimiter) = comment_delimiter(&filled)
    {
        return Err(Problem::at(
            0,
            format!("a property can't contain `{delimiter}` in a Typst note"),
        ));
    }
    Ok(Some(filled))
}

/// YAML with a word in place of each mark.
struct Words<'a> {
    yaml: &'a str,
    marks: Vec<Mark>,
    text: String,
    /// What each word starts with; its mark's number and [`END`] follow.
    start: String,
}

const END: char = 'z';

/// A list or mapping that the reading is inside of.
struct Level {
    flow: bool,
    mapping: bool,
    /// In a mapping, that a key is next.
    key: bool,
}

impl<'a> Words<'a> {
    fn new(yaml: &'a str, marks: Vec<Mark>) -> Self {
        let mut start = "mark".to_owned();
        while yaml.contains(&start) {
            start.push('x');
        }
        let mut text = String::with_capacity(yaml.len());
        let mut from = 0;
        for (number, mark) in marks.iter().enumerate() {
            // `\\{{` is how a quoted text writes `\{{`.
            let before = &yaml[from..mark.range.start];
            let before = match yaml[mark.range.clone()].starts_with('\\') {
                true => before.strip_suffix('\\').unwrap_or(before),
                false => before,
            };
            text.push_str(before);
            text.push_str(&format!("{start}{number}{END}"));
            from = mark.range.end;
        }
        text.push_str(&yaml[from..]);
        Self {
            yaml,
            marks,
            text,
            start,
        }
    }

    /// Where the words are in `text`, and the numbers of their marks.
    fn find(&self, text: &str) -> Vec<(Range<usize>, usize)> {
        let words = text.match_indices(&self.start).filter_map(|(at, _)| {
            let digits = at + self.start.len();
            let end = digits + text[digits..].find(END)?;
            let number = text[digits..end].parse().ok()?;
            Some((at..end + END.len_utf8(), number))
        });
        words.collect()
    }

    fn fill(&self, values: &TemplateValues) -> Result<String, Problem> {
        let mut cuts = Vec::new();
        let mut levels: Vec<Level> = Vec::new();
        for next in Parser::new_from_str(&self.text) {
            let (event, span) = next.map_err(|error| self.unreadable(&error))?;
            let place = span.byte_range().unwrap_or_default();
            let mut is_key = false;
            let is_node = matches!(
                event,
                Event::Scalar(..)
                    | Event::Alias(_)
                    | Event::SequenceStart(..)
                    | Event::MappingStart(..)
            );
            if is_node && let Some(level) = levels.last_mut().filter(|level| level.mapping) {
                is_key = level.key;
                level.key = !level.key;
            }
            let flow = levels.last().is_some_and(|level| level.flow);
            match event {
                Event::SequenceStart(style, ..) | Event::MappingStart(style, ..) => {
                    levels.push(Level {
                        flow: flow || matches!(style, StructureStyle::Flow),
                        mapping: matches!(event, Event::MappingStart(..)),
                        key: true,
                    });
                }
                Event::SequenceEnd | Event::MappingEnd => {
                    levels.pop();
                }
                Event::Scalar(said, style, ..) => {
                    let words = self.find(&said);
                    if words.is_empty() {
                        continue;
                    }
                    if matches!(style, ScalarStyle::Literal | ScalarStyle::Folded) {
                        self.fill_block(&place, values, &mut cuts)?;
                        continue;
                    }
                    let value = match words.as_slice() {
                        [(range, number)] if *range == (0..said.len()) && !is_key => {
                            values.of(&self.marks[*number])?
                        }
                        words => Value::String(self.filled(&said, words, values)?),
                    };
                    cuts.push(self.written(place, &value, style, flow)?);
                }
                _ => {}
            }
        }
        // Those in a comment stay as they are.
        for (range, number) in self.find(&self.text) {
            let is_done = |(cut, _): &(Range<usize>, String)| {
                cut.start <= range.start && range.end <= cut.end
            };
            if !cuts.iter().any(is_done) {
                let written = self.yaml[self.marks[number].range.clone()].to_owned();
                cuts.push((range, written));
            }
        }
        cut(&self.text, cuts)
    }

    fn filled(
        &self,
        said: &str,
        words: &[(Range<usize>, usize)],
        values: &TemplateValues,
    ) -> Result<String, Problem> {
        let mut filled = String::new();
        let mut from = 0;
        for (range, number) in words {
            filled.push_str(&said[from..range.start]);
            filled.push_str(&as_text(&values.of(&self.marks[*number])?));
            from = range.end;
        }
        filled.push_str(&said[from..]);
        Ok(filled)
    }

    /// Text on lines of its own is not escaped, only indented.
    fn fill_block(
        &self,
        place: &Range<usize>,
        values: &TemplateValues,
        cuts: &mut Vec<(Range<usize>, String)>,
    ) -> Result<(), Problem> {
        for (range, number) in self.find(&self.text[place.clone()]) {
            let range = place.start + range.start..place.start + range.end;
            let line = self.text[..range.start]
                .rfind('\n')
                .map_or(0, |found| found + 1);
            let line = &self.text[line..];
            let indent = &line[..line.len() - line.trim_start_matches(' ').len()];
            let value = as_text(&values.of(&self.marks[number])?);
            cuts.push((range, value.replace('\n', &format!("\n{indent}"))));
        }
        Ok(())
    }

    /// `value` in place of what is at `place`, in the same quotes when it is
    /// still text.
    fn written(
        &self,
        mut place: Range<usize>,
        value: &Value,
        style: ScalarStyle,
        flow: bool,
    ) -> Result<(Range<usize>, String), Problem> {
        let text = match (value, style) {
            (Value::Null, _) if !flow => {
                let before = &self.text[..place.start];
                place.start = before.trim_end_matches(' ').len();
                Some(String::new())
            }
            (Value::String(text), ScalarStyle::DoubleQuoted) => serde_json::to_string(text).ok(),
            (Value::String(text), ScalarStyle::SingleQuoted)
                if !text.contains(|char: char| char.is_control()) =>
            {
                Some(format!("'{}'", text.replace('\'', "''")))
            }
            (value, _) => plain(value),
        };
        let text = text.ok_or_else(|| Problem::at(0, "a value can't be written as YAML"))?;
        Ok((place, text))
    }

    fn unreadable(&self, error: &impl std::fmt::Display) -> Problem {
        // Where the YAML stops being right may have words before it, so it is
        // read again as a whole for a message with a line.
        let said = serde_saphyr::from_str::<Value>(&self.text).err();
        let line = said.as_ref().and_then(serde_saphyr::Error::location);
        let line = line.map_or(1, |location| location.line());
        let line = usize::try_from(line).unwrap_or(1).saturating_sub(1);
        let at = self.yaml.split_inclusive('\n').take(line).map(str::len);
        let message = match said {
            Some(said) => said.without_snippet().to_string(),
            None => error.to_string(),
        };
        Problem::at(
            at.sum(),
            format!("the properties can't be read ({message})"),
        )
    }
}

/// `value` on one line, wherever a value can stand.
fn plain(value: &Value) -> Option<String> {
    match value {
        // Dates are text, and written as people and other apps do.
        Value::String(date) if is_date(date) => Some(date.clone()),
        Value::List(items) => {
            let items: Option<Vec<String>> = items.iter().map(plain).collect();
            Some(format!("[{}]", items?.join(", ")))
        }
        // JSON is YAML too.
        Value::Map(_) => serde_json::to_string(value).ok(),
        value => item_text(value),
    }
}
