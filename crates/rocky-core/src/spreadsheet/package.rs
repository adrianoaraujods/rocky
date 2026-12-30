//! The zip package a workbook is: its parts, read within limits, and the same
//! package with some of them replaced. Everything else in it is copied as it
//! is, still packed. Any file may claim to be one, so nothing in it is taken on
//! trust and nothing here can panic.

use std::cell::Cell;
use std::collections::{BTreeMap, HashMap};
use std::ops::{ControlFlow, Range};

use miniz_oxide::inflate::stream::{InflateState, inflate};
use miniz_oxide::{DataFormat, MZFlush, MZStatus};

/// Why a file cannot be read or changed, to follow its name and "it".
pub(super) type Reason = &'static str;
pub(super) type Read<T> = Result<T, Reason>;

pub(super) const DAMAGED: Reason = "is damaged, or is not a workbook";
pub(crate) const TOO_LARGE: Reason = "is too large";
const ENCRYPTED: Reason = "is protected by a password";

/// The most one part read as a whole may have: its relationships, or the list
/// of its sheets. Excel allows 65,530 links in a sheet.
const LARGEST_PART: usize = 32 * 1024 * 1024;

/// The most that is unpacked of one file, all its parts together, and packed
/// bytes gone through for it. A small file can unpack to many gigabytes.
const LARGEST_UNPACKED: usize = 512 * 1024 * 1024;

/// The most that is handed on at a time.
const PIECE: usize = 64 * 1024;

const ENTRY: u32 = 0x0201_4b50;
const LOCAL: u32 = 0x0403_4b50;
const END: u32 = 0x0605_4b50;
const END_64_LOCATOR: u32 = 0x0706_4b50;

const STORED: u16 = 0;
const DEFLATED: u16 = 8;

const IS_ENCRYPTED: u16 = 1;
/// The sizes and the checksum follow the data instead of coming before it.
const SIZES_AFTER: u16 = 1 << 3;

fn u16_at(bytes: &[u8], at: usize) -> Read<u16> {
    let end = at.checked_add(2).ok_or(DAMAGED)?;
    let found = bytes.get(at..end).and_then(|two| two.try_into().ok());
    found.map(u16::from_le_bytes).ok_or(DAMAGED)
}

fn u32_at(bytes: &[u8], at: usize) -> Read<u32> {
    let end = at.checked_add(4).ok_or(DAMAGED)?;
    let found = bytes.get(at..end).and_then(|four| four.try_into().ok());
    found.map(u32::from_le_bytes).ok_or(DAMAGED)
}

fn size_at(bytes: &[u8], at: usize) -> Read<usize> {
    usize::try_from(u32_at(bytes, at)?).map_err(|_| TOO_LARGE)
}

fn put(bytes: &mut [u8], at: usize, value: &[u8]) -> Read<()> {
    let end = at.checked_add(value.len()).ok_or(DAMAGED)?;
    bytes
        .get_mut(at..end)
        .ok_or(DAMAGED)?
        .copy_from_slice(value);
    Ok(())
}

struct Part {
    /// Where its entry in the directory is.
    entry: usize,
    /// Where its own header is, and its data after that.
    local: usize,
    data: Range<usize>,
    flags: u16,
    method: u16,
    crc: u32,
}

/// A zip archive, taken apart.
pub(super) struct Package<'a> {
    bytes: &'a [u8],
    parts: Vec<Part>,
    /// The parts by name. Names ignore case, and some writers use `\`.
    names: HashMap<String, usize>,
    directory: Range<usize>,
    /// Where the record at the end is.
    end: usize,
    /// How much may still be unpacked.
    left: Cell<usize>,
}

impl<'a> Package<'a> {
    pub fn open(bytes: &'a [u8]) -> Read<Self> {
        let end = find_end(bytes)?;
        let count = usize::from(u16_at(bytes, end + 10)?);
        let size = size_at(bytes, end + 12)?;
        let start = size_at(bytes, end + 16)?;
        if count == usize::from(u16::MAX) || start == u32::MAX as usize {
            return Err("is in a format for very large files");
        }
        let stop = start.checked_add(size).filter(|stop| *stop <= end);
        let directory = start..stop.ok_or(DAMAGED)?;
        let mut parts = Vec::new();
        let mut names = HashMap::new();
        let mut at = directory.start;
        for index in 0..count {
            if u32_at(bytes, at)? != ENTRY {
                return Err(DAMAGED);
            }
            let name_start = at + 46;
            let name_end = name_start + usize::from(u16_at(bytes, at + 28)?);
            let name = bytes.get(name_start..name_end).ok_or(DAMAGED)?;
            let local = size_at(bytes, at + 42)?;
            if u32_at(bytes, local)? != LOCAL {
                return Err(DAMAGED);
            }
            let after =
                usize::from(u16_at(bytes, local + 26)?) + usize::from(u16_at(bytes, local + 28)?);
            let data = local + 30 + after;
            let data_end = data.checked_add(size_at(bytes, at + 20)?);
            let data = data..data_end.filter(|end| *end <= bytes.len()).ok_or(DAMAGED)?;
            parts.push(Part {
                entry: at,
                local,
                data,
                flags: u16_at(bytes, at + 8)?,
                method: u16_at(bytes, at + 10)?,
                crc: u32_at(bytes, at + 16)?,
            });
            // Which of the two is the part is for others to guess.
            if names
                .insert(key(&String::from_utf8_lossy(name)), index)
                .is_some()
            {
                return Err(DAMAGED);
            }
            at = name_end
                + usize::from(u16_at(bytes, at + 30)?)
                + usize::from(u16_at(bytes, at + 32)?);
            if at > directory.end {
                return Err(DAMAGED);
            }
        }
        Ok(Self {
            bytes,
            parts,
            names,
            directory,
            end,
            left: Cell::new(LARGEST_UNPACKED),
        })
    }

    /// The part called `name`, if there is one.
    pub fn part(&self, name: &str) -> Option<usize> {
        self.names.get(&key(name)).copied()
    }

    /// Whether there are parts in the folder `name`.
    pub fn has_folder(&self, name: &str) -> bool {
        let folder = format!("{}/", key(name));
        self.names.keys().any(|part| part.starts_with(&folder))
    }

    fn charge(&self, bytes: usize) -> Read<()> {
        let left = self.left.get().checked_sub(bytes).ok_or(TOO_LARGE)?;
        self.left.set(left);
        Ok(())
    }

    /// Hands what `part` holds to `take`, a piece at a time, until that has
    /// enough.
    pub fn unpack(
        &self,
        part: usize,
        mut take: impl FnMut(&[u8]) -> Read<ControlFlow<()>>,
    ) -> Read<()> {
        let part = self.parts.get(part).ok_or(DAMAGED)?;
        if part.flags & IS_ENCRYPTED != 0 {
            return Err(ENCRYPTED);
        }
        let mut packed = self.bytes.get(part.data.clone()).ok_or(DAMAGED)?;
        self.charge(packed.len())?;
        match part.method {
            STORED => {
                for piece in packed.chunks(PIECE) {
                    if take(piece)?.is_break() {
                        break;
                    }
                }
                Ok(())
            }
            DEFLATED => {
                let mut state = InflateState::new_boxed(DataFormat::Raw);
                let mut piece = vec![0; PIECE];
                loop {
                    let step = inflate(&mut state, packed, &mut piece, MZFlush::None);
                    let status = step.status.map_err(|_| DAMAGED)?;
                    packed = packed.get(step.bytes_consumed..).ok_or(DAMAGED)?;
                    self.charge(step.bytes_written)?;
                    let written = piece.get(..step.bytes_written).ok_or(DAMAGED)?;
                    if take(written)?.is_break() || status == MZStatus::StreamEnd {
                        return Ok(());
                    }
                    if step.bytes_consumed == 0 && step.bytes_written == 0 {
                        return Err(DAMAGED);
                    }
                }
            }
            _ => Err("is packed in a way Rocky does not know"),
        }
    }

    /// All of `part`, which is as it was packed.
    pub fn read(&self, part: usize) -> Read<Vec<u8>> {
        let mut whole = Vec::new();
        self.unpack(part, |piece| {
            if whole.len() + piece.len() > LARGEST_PART {
                return Err(TOO_LARGE);
            }
            whole.extend_from_slice(piece);
            Ok(ControlFlow::Continue(()))
        })?;
        let crc = self.parts.get(part).map(|part| part.crc);
        if crc != Some(crc32fast::hash(&whole)) {
            return Err(DAMAGED);
        }
        Ok(whole)
    }

    /// The package with other contents for some of its parts. The rest, the
    /// order and what the directory says of each part included, stays as it is.
    pub fn with(&self, contents: &BTreeMap<usize, Vec<u8>>) -> Read<Vec<u8>> {
        // It would tell where the directory was.
        let locator = self.end.checked_sub(20).map(|at| u32_at(self.bytes, at));
        if locator == Some(Ok(END_64_LOCATOR)) {
            return Err("is in a format for very large files");
        }
        let mut order: Vec<usize> = (0..self.parts.len()).collect();
        order.sort_by_key(|part| self.parts[*part].local);
        let mut written = Vec::with_capacity(self.bytes.len() + 1024);
        let mut directory = self
            .bytes
            .get(self.directory.clone())
            .ok_or(DAMAGED)?
            .to_vec();
        // Up to where the file is copied.
        let mut copied = 0;
        for (at, index) in order.iter().enumerate() {
            let part = &self.parts[*index];
            let next = order.get(at + 1).map(|next| self.parts[*next].local);
            let next = next.unwrap_or(self.directory.start);
            if part.data.end > next {
                return Err(DAMAGED);
            }
            let before = self.bytes.get(copied..part.local).ok_or(DAMAGED)?;
            written.extend_from_slice(before);
            copied = part.local;
            let entry = part.entry - self.directory.start;
            let local = u32::try_from(written.len()).map_err(|_| TOO_LARGE)?;
            put(&mut directory, entry + 42, &local.to_le_bytes())?;
            let Some(content) = contents.get(index) else {
                continue;
            };
            let packed = match part.method {
                STORED => content.clone(),
                DEFLATED => miniz_oxide::deflate::compress_to_vec(content, 6),
                _ => return Err(DAMAGED),
            };
            let flags = (part.flags & !SIZES_AFTER).to_le_bytes();
            let mut sizes = crc32fast::hash(content).to_le_bytes().to_vec();
            for size in [packed.len(), content.len()] {
                let size = u32::try_from(size).map_err(|_| TOO_LARGE)?;
                sizes.extend_from_slice(&size.to_le_bytes());
            }
            put(&mut directory, entry + 8, &flags)?;
            put(&mut directory, entry + 16, &sizes)?;
            // Without the extra fields, which may have the sizes too.
            let name_end = part.local + 30 + usize::from(u16_at(self.bytes, part.local + 26)?);
            let header = self.bytes.get(part.local..name_end).ok_or(DAMAGED)?;
            let mut header = header.to_vec();
            put(&mut header, 6, &flags)?;
            put(&mut header, 14, &sizes)?;
            put(&mut header, 28, &[0, 0])?;
            written.extend_from_slice(&header);
            written.extend_from_slice(&packed);
            copied = next;
        }
        let before = self.bytes.get(copied..self.directory.start);
        written.extend_from_slice(before.ok_or(DAMAGED)?);
        let start = u32::try_from(written.len()).map_err(|_| TOO_LARGE)?;
        written.extend_from_slice(&directory);
        let end = written.len() + (self.end - self.directory.end);
        written.extend_from_slice(self.bytes.get(self.directory.end..).ok_or(DAMAGED)?);
        put(&mut written, end + 16, &start.to_le_bytes())?;
        Ok(written)
    }
}

/// Where the record that ends an archive is. A comment may follow it.
fn find_end(bytes: &[u8]) -> Read<usize> {
    let last = bytes.len().checked_sub(22).ok_or(DAMAGED)?;
    let first = last.saturating_sub(usize::from(u16::MAX));
    (first..=last)
        .rev()
        .find(|at| {
            u32_at(bytes, *at) == Ok(END)
                && u16_at(bytes, at + 20)
                    .is_ok_and(|comment| at + 22 + usize::from(comment) <= bytes.len())
        })
        .ok_or(DAMAGED)
}

fn key(name: &str) -> String {
    let name = name.replace('\\', "/");
    name.trim_start_matches('/').to_lowercase()
}
