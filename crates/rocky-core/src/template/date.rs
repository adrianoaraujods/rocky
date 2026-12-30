//! The date and time of a template, and how `{{ today("DD/MM/YYYY") }}` writes
//! it: with the codes that Obsidian and Moment use, those of them that are the
//! same in every language.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct LocalTime {
    year: u32,
    month: u32,
    day: u32,
    hour: u32,
    minute: u32,
    second: u32,
}

/// The letters that are codes in Moment. Any other is itself, as the `T` of an
/// ISO date and time.
const CODES: &str = "MQDdeEwWYyNgGAaHhkmsSzZXxLlo";

impl LocalTime {
    /// Reads `2026-12-24T14:30:05`.
    pub fn parse(text: &str) -> Option<Self> {
        const FORM: &[u8] = b"0000-00-00T00:00:00";
        let fits = text.len() == FORM.len()
            && text.bytes().zip(FORM).all(|(byte, form)| match form {
                b'0' => byte.is_ascii_digit(),
                form => byte == *form,
            });
        if !fits {
            return None;
        }
        let part = |from: usize, to: usize| text.get(from..to)?.parse().ok();
        let time = Self {
            year: part(0, 4)?,
            month: part(5, 7)?,
            day: part(8, 10)?,
            hour: part(11, 13)?,
            minute: part(14, 16)?,
            second: part(17, 19)?,
        };
        let is_time = (1..=12).contains(&time.month)
            && (1..=31).contains(&time.day)
            && time.hour < 24
            && time.minute < 60
            && time.second < 60;
        is_time.then_some(time)
    }

    pub fn date(&self) -> String {
        format!("{:04}-{:02}-{:02}", self.year, self.month, self.day)
    }

    pub fn date_and_time(&self) -> String {
        format!(
            "{}T{:02}:{:02}:{:02}",
            self.date(),
            self.hour,
            self.minute,
            self.second
        )
    }

    /// The time as `format` has it. What is in `[brackets]` is written as it is.
    pub fn format(&self, format: &str) -> Result<String, String> {
        let mut written = String::new();
        let mut rest = format;
        while let Some(char) = rest.chars().next() {
            if let Some((text, after)) = rest.strip_prefix('[').and_then(|at| at.split_once(']')) {
                written.push_str(text);
                rest = after;
                continue;
            }
            let length = rest.find(|other| other != char).unwrap_or(rest.len());
            let (run, after) = rest.split_at(length);
            rest = after;
            if CODES.contains(char) {
                written.push_str(&self.code(run)?);
            } else {
                written.push_str(run);
            }
        }
        Ok(written)
    }

    fn code(&self, code: &str) -> Result<String, String> {
        let hour_of_12 = (self.hour + 11) % 12 + 1;
        let half = if self.hour < 12 { "am" } else { "pm" };
        Ok(match code {
            "YYYY" => format!("{:04}", self.year),
            "YY" => format!("{:02}", self.year % 100),
            "MM" => format!("{:02}", self.month),
            "M" => self.month.to_string(),
            "DD" => format!("{:02}", self.day),
            "D" => self.day.to_string(),
            "HH" => format!("{:02}", self.hour),
            "H" => self.hour.to_string(),
            "hh" => format!("{hour_of_12:02}"),
            "h" => hour_of_12.to_string(),
            "mm" => format!("{:02}", self.minute),
            "m" => self.minute.to_string(),
            "ss" => format!("{:02}", self.second),
            "s" => self.second.to_string(),
            "a" => half.into(),
            "A" => half.to_uppercase(),
            _ => {
                return Err(format!(
                    "\"{code}\" is not known in a date format; there are YYYY, YY, MM, M, DD, D, HH, H, hh, h, mm, m, ss, s, A and a, and text goes in [brackets]"
                ));
            }
        })
    }
}
