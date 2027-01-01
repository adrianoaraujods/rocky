//! Takes apart and makes the zip packages that workbooks are.
#![allow(dead_code, reason = "each suite uses some of it")]

use miniz_oxide::deflate::compress_to_vec;
use miniz_oxide::inflate::decompress_to_vec;

pub(crate) fn number(bytes: &[u8], at: usize, size: usize) -> usize {
    let bytes = bytes[at..at + size].iter().rev();
    bytes.fold(0, |number, byte| number << 8 | usize::from(*byte))
}

/// A part of a zip archive, all of it still packed.
#[derive(PartialEq)]
pub(crate) struct Part {
    pub name: String,
    /// Its entry in the directory, but for the offset.
    pub entry: Vec<u8>,
    pub header: Vec<u8>,
    pub data: Vec<u8>,
}

pub(crate) fn parts(bytes: &[u8]) -> Vec<Part> {
    let end = bytes.len() - 22;
    assert_eq!(&bytes[end..end + 4], b"PK\x05\x06");
    let mut at = number(bytes, end + 16, 4);
    let mut parts = Vec::new();
    for _ in 0..number(bytes, end + 10, 2) {
        let name = number(bytes, at + 28, 2);
        let next = at + 46 + name + number(bytes, at + 30, 2) + number(bytes, at + 32, 2);
        let local = number(bytes, at + 42, 4);
        let data = local + 30 + number(bytes, local + 26, 2) + number(bytes, local + 28, 2);
        parts.push(Part {
            name: String::from_utf8(bytes[at + 46..at + 46 + name].to_vec()).unwrap(),
            entry: [&bytes[at..at + 42], &bytes[at + 46..next]].concat(),
            header: bytes[local..data].to_vec(),
            data: bytes[data..data + number(bytes, at + 20, 4)].to_vec(),
        });
        at = next;
    }
    assert_eq!(at, end);
    parts
}

/// The text of the part `name`, unpacked, with its checksum looked at.
pub(crate) fn part(bytes: &[u8], name: &str) -> String {
    let parts = parts(bytes);
    let part = parts.iter().find(|part| part.name == name).unwrap();
    let whole = match number(&part.entry, 10, 2) {
        0 => part.data.clone(),
        _ => decompress_to_vec(&part.data).unwrap(),
    };
    assert_eq!(number(&part.entry, 16, 4), crc32fast::hash(&whole) as usize);
    assert_eq!(number(&part.entry, 24, 4), whole.len());
    String::from_utf8(whole).unwrap()
}

/// The parts that are not the very same bytes in `after`, which has the same
/// ones in the same order.
pub(crate) fn changed_parts(before: &[u8], after: &[u8]) -> Vec<String> {
    let (before, after) = (parts(before), parts(after));
    assert_eq!(before.len(), after.len());
    let mut changed = Vec::new();
    for (before, after) in before.into_iter().zip(after) {
        assert_eq!(before.name, after.name);
        if before != after {
            changed.push(before.name);
        }
    }
    changed
}

/// How the parts of a made-up package are written.
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Zip {
    Stored,
    /// Packed, with the sizes after the data, as programs that stream do.
    Streamed,
    Encrypted,
}

pub(crate) fn zip(files: &[(&str, &str)], how: Zip) -> Vec<u8> {
    let (mut all, mut directory) = (b"before".to_vec(), Vec::new());
    for (name, text) in files {
        let packed = match how {
            Zip::Streamed => compress_to_vec(text.as_bytes(), 1),
            _ => text.as_bytes().to_vec(),
        };
        let local = all.len() as u32;
        let (flags, method) = match how {
            Zip::Stored => (0u16, 0u16),
            Zip::Streamed => (8, 8),
            Zip::Encrypted => (1, 0),
        };
        let mut sizes = Vec::new();
        for size in [
            crc32fast::hash(text.as_bytes()),
            packed.len() as u32,
            text.len() as u32,
        ] {
            sizes.extend(size.to_le_bytes());
        }
        let mut common = [flags.to_le_bytes(), method.to_le_bytes()].concat();
        common.extend([1, 2, 3, 4]);
        let name_length = (name.len() as u16).to_le_bytes();
        all.extend(b"PK\x03\x04\x14\0");
        all.extend(&common);
        all.extend(if how == Zip::Streamed {
            vec![0; 12]
        } else {
            sizes.clone()
        });
        all.extend(name_length);
        all.extend([4, 0]);
        all.extend(name.as_bytes());
        all.extend(b"\x99\x99\0\0");
        all.extend(&packed);
        if how == Zip::Streamed {
            all.extend(b"PK\x07\x08");
            all.extend(&sizes);
        }
        directory.extend(b"PK\x01\x02\x14\0\x14\0");
        directory.extend(&common);
        directory.extend(&sizes);
        directory.extend(name_length);
        directory.extend([0; 12]);
        directory.extend(local.to_le_bytes());
        directory.extend(name.as_bytes());
    }
    let start = all.len() as u32;
    all.extend(&directory);
    all.extend(b"PK\x05\x06\0\0\0\0");
    all.extend(
        [files.len() as u16, files.len() as u16]
            .map(u16::to_le_bytes)
            .concat(),
    );
    all.extend((directory.len() as u32).to_le_bytes());
    all.extend(start.to_le_bytes());
    all.extend([0, 0]);
    all
}
