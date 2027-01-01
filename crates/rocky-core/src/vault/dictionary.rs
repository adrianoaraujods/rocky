//! The words the user added to the vault's spelling (issue #163), in
//! `.rocky/dictionary.txt`: one per line, sorted, so that two devices that add
//! words rarely change the same place.

use super::*;

const DICTIONARY_PATH: &str = ".rocky/dictionary.txt";
const MARK: char = '\u{feff}';

impl<S: Storage> Vault<S> {
    /// The user's own words, in the order of the file; none without one. From
    /// then on [`sweep_step`](Self::sweep_step) tells when the file changes.
    pub async fn read_dictionary(&mut self) -> Result<Vec<String>> {
        let bytes = self.dictionary_bytes().await?;
        // Someone else may have yet to hear of what is new in it.
        if self.dictionary.is_none() {
            self.dictionary = Some(bytes.as_deref().map(content_hash));
        }
        Ok(words_in(&text_in(bytes)?))
    }

    /// Adds `word` to the user's own as it is written, unless it is there
    /// already. Fails, and changes nothing, when it is not
    /// one word or the file is not UTF-8 text.
    pub async fn add_word(&mut self, word: &str) -> Result<()> {
        let word = word.trim();
        if word.is_empty() || word.contains(char::is_whitespace) {
            return Err(Error::InvalidWord(word.to_owned()));
        }
        let mut text = text_in(self.dictionary_bytes().await?)?;
        if words_in(&text).iter().any(|known| known == word) {
            return Ok(());
        }
        let ending = if text.contains("\r\n") { "\r\n" } else { "\n" };
        // Before the first that comes after it, and no other line moves.
        let mut at = if text.starts_with(MARK) {
            MARK.len_utf8()
        } else {
            0
        };
        let mut place = None;
        for line in text[at..].split_inclusive('\n') {
            if line.trim() > word {
                place = Some(at);
                break;
            }
            at += line.len();
        }
        match place {
            Some(place) => text.insert_str(place, &format!("{word}{ending}")),
            None => {
                if !text.is_empty() && !text.ends_with(['\n', MARK]) {
                    text.push_str(ending);
                }
                text.push_str(word);
                text.push_str(ending);
            }
        }
        self.write_dictionary(&text).await
    }

    /// Takes `word` out of the user's own, as it is written there. Fails, and
    /// changes nothing, when the file is not UTF-8 text.
    pub async fn remove_word(&mut self, word: &str) -> Result<()> {
        let text = text_in(self.dictionary_bytes().await?)?;
        let body = text.trim_start_matches(MARK);
        let mut kept = text[..text.len() - body.len()].to_owned();
        kept.extend(
            body.split_inclusive('\n')
                .filter(|line| line.trim() != word || word.is_empty()),
        );
        if kept == text {
            return Ok(());
        }
        self.write_dictionary(&kept).await
    }

    /// Whether the user's own words changed since this was last asked, once
    /// someone has read them.
    pub(super) async fn dictionary_changed(&mut self) -> bool {
        let Some(told) = self.dictionary else {
            return false;
        };
        // One that cannot be read now is looked at again by the next sweep.
        let Ok(bytes) = self.dictionary_bytes().await else {
            return false;
        };
        let now = bytes.as_deref().map(content_hash);
        self.dictionary = Some(now);
        now != told
    }

    async fn dictionary_bytes(&self) -> Result<Option<Vec<u8>>> {
        self.storage.read(&dictionary_path()?).await
    }

    async fn write_dictionary(&self, text: &str) -> Result<()> {
        self.storage
            .write(&dictionary_path()?, text.as_bytes())
            .await
    }
}

pub(super) fn dictionary_path() -> Result<VaultPath> {
    VaultPath::new(DICTIONARY_PATH)
}

fn text_in(bytes: Option<Vec<u8>>) -> Result<String> {
    String::from_utf8(bytes.unwrap_or_default())
        .map_err(|_| Error::Storage(format!("\"{DICTIONARY_PATH}\" is not UTF-8 text")))
}

fn words_in(text: &str) -> Vec<String> {
    let lines = text.trim_start_matches(MARK).lines().map(str::trim);
    lines
        .filter(|line| !line.is_empty())
        .map(str::to_owned)
        .collect()
}
