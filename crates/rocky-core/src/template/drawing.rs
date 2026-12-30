//! The marks in a drawing: in its properties, and in the text it shows.

use std::ops::Range;

use super::{Problem, TemplateValues, cut};
use crate::drawing::{Drawing, DrawnText, Said, escape};
use crate::properties::Value;

/// The most of a text that a message quotes.
const QUOTED: usize = 60;

pub(super) fn fill(text: &str, values: &TemplateValues) -> Result<String, Problem> {
    let Some(drawing) = Drawing::parse(text).map_err(Problem::whole)? else {
        return Ok(text.to_owned());
    };
    let mut cuts = Vec::new();
    for said in drawing.property_values() {
        let filled = values.fill_value(&said.text);
        if let Some(filled) = filled.map_err(|problem| found_in(&said, problem))? {
            cuts.push((said.place, json(&filled)));
        }
    }
    let texts_only = drawing
        .property_keys()
        .into_iter()
        .chain(drawing.names_and_links());
    for said in texts_only {
        if let Some(filled) = filled(&said, values)? {
            cuts.push((said.place, filled));
        }
    }
    for DrawnText {
        said,
        wrapped,
        unmeasured,
    } in drawing.texts()
    {
        if let Some(filled) = filled(&said, values)? {
            // The lines it is broken into on the canvas could break a mark.
            cuts.extend(wrapped.map(|place| (place, filled.clone())));
            cuts.push((said.place, filled));
            cuts.push(unmeasured);
        }
    }
    cut(text, cuts)
}

/// What `said` becomes, as JSON; `None` when it has no marks.
fn filled(said: &Said, values: &TemplateValues) -> Result<Option<String>, Problem> {
    let filled = values.fill(&said.text);
    let filled = filled.map_err(|problem| found_in(said, problem))?;
    Ok(filled.map(|text| json(&Value::String(text))))
}

fn json(value: &Value) -> String {
    match value {
        Value::String(text) => format!("\"{}\"", escape(text)),
        value => serde_json::to_string(value).unwrap_or_else(|_| "null".into()),
    }
}

/// `problem` at the place of the text it is in, which it quotes: few people
/// know the lines of a drawing's file.
fn found_in(said: &Said, problem: Problem) -> Problem {
    let Range { start, .. } = said.place;
    let mut quoted: String = said.text.chars().take(QUOTED).collect();
    if quoted.len() < said.text.len() {
        quoted.push('…');
    }
    let quoted = quoted.replace(['\n', '\r'], " ");
    Problem::at(start, format!("{} (in “{quoted}”)", problem.message))
}
