//! Puts links in the PDFs that WebKitGTK makes, which have none.
//!
//! The app gives each link a background that cannot be seen (`markLinks` in
//! `packages/client/src/tauri.ts`): its colour is the link's number, and its
//! opacity 1/255. So the place of a link is where the PDF has that colour.

use lopdf::content::{Content, Operation};
use lopdf::{Dictionary, Document, Object, ObjectId, StringFormat, dictionary};

/// How many drawings can be in each other.
const MOST_NESTED: usize = 32;

/// The PDF `pdf` with `links` at the places marked for them.
pub fn put_links(pdf: &[u8], links: &[String]) -> lopdf::Result<Vec<u8>> {
    let mut document = Document::load_mem(pdf)?;
    let pages: Vec<ObjectId> = document.get_pages().into_values().collect();
    for page in pages {
        let mut finder = Finder {
            document: &document,
            found: Vec::new(),
        };
        let resources = finder.page_resources(page);
        let content = document.get_and_decode_page_content(page)?;
        finder.read(&content, resources, State::default(), 0);

        let mut annotations = Vec::new();
        for Mark { link, rect } in finder.found {
            let Some(url) = links.get(link) else {
                continue;
            };
            let link = dictionary! {
                "Type" => "Annot",
                "Subtype" => "Link",
                "Rect" => rect.map(|side| Object::Real(side.into())).to_vec(),
                "Border" => vec![0.into(), 0.into(), 0.into()],
                "A" => dictionary! {
                    "S" => "URI",
                    "URI" => Object::String(url.clone().into_bytes(), StringFormat::Literal),
                },
            };
            annotations.push(document.add_object(link).into());
        }
        if !annotations.is_empty() {
            document
                .get_dictionary_mut(page)?
                .set("Annots", Object::Array(annotations));
        }
    }
    let mut written = Vec::new();
    document.save_to(&mut written)?;
    Ok(written)
}

/// Where a link shows, once for each of its lines.
struct Mark {
    link: usize,
    rect: [f32; 4],
}

type Matrix = [f32; 6];

/// What of the graphics state says where and in which colour is drawn.
#[derive(Clone, Copy)]
struct State {
    matrix: Matrix,
    fill: [f32; 3],
    opacity: f32,
}

impl Default for State {
    fn default() -> Self {
        Self {
            matrix: [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            fill: [0.0; 3],
            opacity: 1.0,
        }
    }
}

impl State {
    /// The link whose mark this colour is.
    fn link(&self) -> Option<usize> {
        // In 255ths, which the PDF has to about four decimals.
        let level = |part: f32| (part * 255.0).round().clamp(0.0, 255.0);
        if self.opacity <= 0.0 || (level(self.opacity) - 1.0).abs() > f32::EPSILON {
            return None;
        }
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let [red, green, blue] = self.fill.map(|part| level(part) as usize);
        Some(red << 16 | green << 8 | blue)
    }

    /// The corners of a rectangle as it is on the page.
    fn place(&self, [x, y, width, height]: [f32; 4]) -> [f32; 4] {
        let [a, b, c, d, e, f] = self.matrix;
        let corners = [
            (x, y),
            (x + width, y),
            (x, y + height),
            (x + width, y + height),
        ]
        .map(|(x, y)| (a * x + c * y + e, b * x + d * y + f));
        corners.into_iter().fold(
            [f32::MAX, f32::MAX, f32::MIN, f32::MIN],
            |[left, bottom, right, top], (x, y)| {
                [left.min(x), bottom.min(y), right.max(x), top.max(y)]
            },
        )
    }
}

/// `inner` and then `outer`.
fn combined(inner: Matrix, outer: Matrix) -> Matrix {
    let [a, b, c, d, e, f] = inner;
    let [p, q, r, s, t, u] = outer;
    [
        a * p + b * r,
        a * q + b * s,
        c * p + d * r,
        c * q + d * s,
        e * p + f * r + t,
        e * q + f * s + u,
    ]
}

struct Finder<'a> {
    document: &'a Document,
    found: Vec<Mark>,
}

impl<'a> Finder<'a> {
    fn dictionary(&self, object: &'a Object) -> Option<&'a Dictionary> {
        self.document.dereference(object).ok()?.1.as_dict().ok()
    }

    /// The resources of a page, or those of what it is in.
    fn page_resources(&self, page: ObjectId) -> Option<&'a Dictionary> {
        let mut node = self.document.get_dictionary(page).ok()?;
        for _ in 0..MOST_NESTED {
            if let Ok(resources) = node.get(b"Resources") {
                return self.dictionary(resources);
            }
            node = self.dictionary(node.get(b"Parent").ok()?)?;
        }
        None
    }

    fn resource(
        &self,
        resources: Option<&'a Dictionary>,
        kind: &[u8],
        operation: &Operation,
    ) -> Option<&'a Object> {
        let name = operation.operands.first()?.as_name().ok()?;
        let named = self.dictionary(resources?.get(kind).ok()?)?;
        Some(self.document.dereference(named.get(name).ok()?).ok()?.1)
    }

    /// Finds the marks in what is drawn, and in the drawings in it.
    fn read(
        &mut self,
        content: &Content,
        resources: Option<&'a Dictionary>,
        mut state: State,
        depth: usize,
    ) {
        let mut saved = Vec::new();
        let mut rects: Vec<[f32; 4]> = Vec::new();
        for operation in &content.operations {
            match operation.operator.as_str() {
                "q" => saved.push(state),
                "Q" => state = saved.pop().unwrap_or(state),
                "cm" => {
                    if let Some(matrix) = numbers(&operation.operands) {
                        state.matrix = combined(matrix, state.matrix);
                    }
                }
                "rg" => state.fill = numbers(&operation.operands).unwrap_or(state.fill),
                "gs" => {
                    let look = self.resource(resources, b"ExtGState", operation);
                    if let Some(opacity) = look
                        .and_then(|look| look.as_dict().ok()?.get(b"ca").ok())
                        .and_then(|opacity| opacity.as_float().ok())
                    {
                        state.opacity = opacity;
                    }
                }
                "re" => rects.extend(numbers(&operation.operands)),
                "f" | "F" | "f*" => {
                    if let Some(link) = state.link() {
                        self.found.extend(rects.iter().map(|rect| Mark {
                            link,
                            rect: state.place(*rect),
                        }));
                    }
                    rects.clear();
                }
                "n" | "S" | "s" | "B" | "B*" | "b" | "b*" => rects.clear(),
                "Do" if depth < MOST_NESTED => {
                    let drawing = self.resource(resources, b"XObject", operation);
                    let Some(form) = drawing.and_then(|drawing| drawing.as_stream().ok()) else {
                        continue;
                    };
                    if form.dict.get(b"Subtype").and_then(Object::as_name).ok() != Some(b"Form") {
                        continue;
                    }
                    let Some(content) = form
                        .get_plain_content()
                        .ok()
                        .and_then(|content| Content::decode(&content).ok())
                    else {
                        continue;
                    };
                    let matrix = form
                        .dict
                        .get(b"Matrix")
                        .and_then(Object::as_array)
                        .ok()
                        .and_then(|matrix| numbers(matrix));
                    let mut inside = state;
                    if let Some(matrix) = matrix {
                        inside.matrix = combined(matrix, inside.matrix);
                    }
                    let own = form.dict.get(b"Resources").ok();
                    let own = own.and_then(|own| self.dictionary(own)).or(resources);
                    self.read(&content, own, inside, depth + 1);
                }
                _ => {}
            }
        }
    }
}

fn numbers<const COUNT: usize>(objects: &[Object]) -> Option<[f32; COUNT]> {
    let numbers: Vec<f32> = objects
        .iter()
        .filter_map(|one| one.as_float().ok())
        .collect();
    numbers.try_into().ok()
}

#[cfg(test)]
mod tests {
    use lopdf::Stream;

    use super::*;

    /// A page as WebKitGTK 2.54 writes one, with a drawing in it.
    fn page(content: &str, drawing: &str) -> Vec<u8> {
        let mut document = Document::with_version("1.4");
        let looks = dictionary! {
            "G3" => dictionary! { "ca" => 1 },
            "G5" => dictionary! { "ca" => Object::Real(0.0039) },
        };
        let form = document.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Form",
                "Matrix" => vec![1.into(), 0.into(), 0.into(), 1.into(), 0.into(), 5.into()],
                "Resources" => dictionary! { "ExtGState" => looks.clone() },
            },
            drawing.as_bytes().to_vec(),
        ));
        let content =
            document.add_object(Stream::new(Dictionary::new(), content.as_bytes().to_vec()));
        let pages = document.new_object_id();
        let page = document.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
            "Contents" => content,
            "Resources" => dictionary! {
                "ExtGState" => looks,
                "XObject" => dictionary! { "X7" => form },
            },
        });
        document.objects.insert(
            pages,
            dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 }.into(),
        );
        let catalog = document.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages });
        document.trailer.set("Root", catalog);
        let mut written = Vec::new();
        document.save_to(&mut written).unwrap();
        written
    }

    /// The address and the rounded place of each link of the only page.
    fn links_in(pdf: &[u8]) -> Vec<(String, [i32; 4])> {
        let document = Document::load_mem(pdf).unwrap();
        let page = document.get_pages()[&1];
        let Ok(annotations) = document
            .get_dictionary(page)
            .unwrap()
            .get(b"Annots")
            .and_then(Object::as_array)
        else {
            return Vec::new();
        };
        annotations
            .iter()
            .map(|link| {
                let link = document.dereference(link).unwrap().1.as_dict().unwrap();
                let url = link.get(b"A").unwrap().as_dict().unwrap().get(b"URI");
                let rect: [f32; 4] =
                    numbers(link.get(b"Rect").unwrap().as_array().unwrap()).unwrap();
                #[allow(clippy::cast_possible_truncation)]
                let rect = rect.map(|side| side.round() as i32);
                (
                    String::from_utf8(url.unwrap().as_str().unwrap().to_vec()).unwrap(),
                    rect,
                )
            })
            .collect()
    }

    fn urls(count: usize) -> Vec<String> {
        (0..count)
            .map(|at| format!("https://example.com/{at}"))
            .collect()
    }

    #[test]
    fn links_are_where_their_colour_is() {
        // The second goes over two lines; what is opaque is no mark.
        let pdf = page(
            "1 0 0 -1 0 842 cm q .5 0 0 .5 10 20 cm \
             0 0 0 rg /G5 gs 40 16 30 20 re f \
             0 0 .0039 rg /G3 gs 40 32 30 1 re f \
             /G5 gs 100 16 400 20 re f 0 36 50 20 re f \
             Q",
            "",
        );
        assert_eq!(
            links_in(&put_links(&pdf, &urls(2)).unwrap()),
            [
                ("https://example.com/0".to_owned(), [30, 804, 45, 814]),
                ("https://example.com/1".to_owned(), [60, 804, 260, 814]),
                ("https://example.com/1".to_owned(), [10, 794, 35, 804]),
            ]
        );
    }

    #[test]
    fn links_in_a_drawing_of_the_page_are_found() {
        // The number 0x010203 is more than there are links.
        let pdf = page(
            "q 1 0 0 1 100 200 cm /X7 Do Q",
            "0 .0039 .0039 rg /G5 gs 1 1 10 10 re f \
             .0039 .0078 .0118 rg 1 1 10 10 re f",
        );
        assert_eq!(
            links_in(&put_links(&pdf, &urls(300)).unwrap()),
            [("https://example.com/257".to_owned(), [101, 206, 111, 216])]
        );
    }

    #[test]
    fn a_page_without_links_has_none() {
        let pdf = page("0 0 1 rg 1 1 10 10 re f", "");
        assert_eq!(links_in(&put_links(&pdf, &urls(300)).unwrap()), []);
    }
}
