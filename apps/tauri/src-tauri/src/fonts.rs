//! The system's fonts, for notes that name a font family Rocky doesn't
//! bundle (user story 20). The Typst engine in the webview asks for a family
//! by name; the shell answers with every font file of that family.

use std::{collections::HashSet, path::Path};

/// Where Android keeps its fonts: the system's, and those a device maker or
/// carrier adds.
#[cfg(target_os = "android")]
const ANDROID_FONT_DIRS: [&str; 2] = ["/system/fonts", "/product/fonts"];

/// An index of installed fonts. Building it reads only font metadata.
pub struct SystemFonts {
    database: fontdb::Database,
}

impl SystemFonts {
    /// Indexes the fonts installed on this system.
    pub fn load() -> Self {
        let mut database = fontdb::Database::new();
        database.load_system_fonts();
        // fontdb knows no font folders on Android, so name Android's own.
        #[cfg(target_os = "android")]
        for dir in ANDROID_FONT_DIRS {
            database.load_fonts_dir(dir);
        }
        Self { database }
    }

    /// Indexes the fonts in `dirs` only.
    pub fn from_dirs<P: AsRef<Path>>(dirs: &[P]) -> Self {
        let mut database = fontdb::Database::new();
        for dir in dirs {
            database.load_fonts_dir(dir);
        }
        Self { database }
    }

    /// The bytes of every font file with a face in `family` (matched without
    /// regard to case, as Typst does), each file once. Files that can no
    /// longer be read are left out.
    pub fn family_files(&self, family: &str) -> Vec<Vec<u8>> {
        let mut seen = HashSet::new();
        let mut files = Vec::new();
        for face in self.database.faces() {
            let in_family = face
                .families
                .iter()
                .any(|(name, _)| name.to_lowercase() == family.to_lowercase());
            if !in_family {
                continue;
            }
            // A collection (`.ttc`) holds several faces: send the file once,
            // the engine installs every face in it.
            let key = match &face.source {
                fontdb::Source::File(path) | fontdb::Source::SharedFile(path, _) => {
                    Some(path.clone())
                }
                fontdb::Source::Binary(_) => None,
            };
            if key.as_ref().is_some_and(|path| !seen.insert(path.clone())) {
                continue;
            }
            if let Some(bytes) = self
                .database
                .with_face_data(face.id, |data, _| data.to_vec())
            {
                files.push(bytes);
            }
        }
        files
    }
}

#[cfg(test)]
mod tests {
    use std::{fs, path::PathBuf};

    use super::*;

    /// Rocky's bundled fonts, standing in for a system font folder.
    fn bundled(dir: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../packages/engine/fonts")
            .join(dir)
    }

    fn files_in(dir: &str) -> Vec<Vec<u8>> {
        let mut files: Vec<Vec<u8>> = fs::read_dir(bundled(dir))
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|path| {
                path.extension()
                    .is_some_and(|ext| ext == "ttf" || ext == "otf")
            })
            .map(|path| fs::read(path).unwrap())
            .collect();
        files.sort();
        files
    }

    #[test]
    fn answers_a_family_with_every_file_of_it_whatever_the_case() {
        let fonts = SystemFonts::from_dirs(&[bundled("text"), bundled("code")]);

        let mut files = fonts.family_files("iosevka concrete code");
        files.sort();

        assert_eq!(files.len(), 4);
        assert_eq!(files, files_in("code"));
    }

    #[test]
    fn answers_an_unknown_family_with_no_files() {
        let fonts = SystemFonts::from_dirs(&[bundled("text")]);

        assert!(fonts.family_files("no such family").is_empty());
        assert!(fonts.family_files("iosevka concrete code").is_empty());
    }
}
