//! Dependencies (ADR-0024): notes compose with Typst imports, and Rocky
//! tracks them. Every `#import "<path>"`, `#include "<path>"` and call of a
//! function that reads a file (`image("<path>")`, `csv("<path>")`) in a note's
//! source is an edge to the file it names, read statically with `typst-syntax`
//! like [`crate::extract_links`] reads links. The vault is the Typst project
//! root: an import starting with `/` is vault-root, anything else is relative to
//! the importing note's folder.
//! Package imports (`@preview/...`) are not vault files and are skipped.
//! A `path("<path>")` counts too, as it may be given to one of these. All
//! these paths follow a rename or move.

use std::ops::Range;
use std::path::Path;

use typst_syntax::ast;
use typst_syntax::{LinkedNode, SyntaxKind, is_ident, parse_code};

use crate::VaultPath;
use crate::links::{Link, LinkSyntax, Strings, join_relative, relative_target};
use crate::source::walk;

/// The functions whose first argument names files, besides `#import` and
/// `#include`. An image's `icc` and a bibliography's `style` can name one too;
/// of `raw`, only the `theme` and `syntaxes` do, and of `cite` the `style`.
const PATH_FUNCTIONS: [&str; 13] = [
    "image",
    "read",
    "csv",
    "json",
    "yaml",
    "toml",
    "xml",
    "cbor",
    "bibliography",
    "plugin",
    "path",
    "raw",
    "cite",
];

/// Every dependency path in a note's `text`, in source order: the string of
/// each `#import "<path>"`, `#include "<path>"` and call of a function that
/// reads or names a file, in markup or in code. Package imports (paths starting
/// with `@`) are skipped, and so are links in comments and raw text.
pub fn extract_dependencies(text: &str) -> Vec<String> {
    let mut paths = PathReader::default();
    walk(text, |node| paths.visit(node));
    paths.finish().1
}

/// Reads the files a note names by path from the nodes of its syntax tree.
#[derive(Debug, Default)]
pub(crate) struct PathReader {
    /// Each path, with the function it is given to when that is called by its
    /// name alone, which the note may have given to another one.
    paths: Vec<(Link, Option<&'static str>)>,
    dependencies: Vec<(String, Option<&'static str>)>,
    /// Which of [`PATH_FUNCTIONS`] are functions of the note's own, and `pdf`
    /// when it is.
    redefined: Vec<&'static str>,
}

impl PathReader {
    pub fn visit(&mut self, node: &LinkedNode) {
        match node.kind() {
            SyntaxKind::ModuleImport => {
                let Some(import) = node.cast::<ast::ModuleImport>() else {
                    return;
                };
                if let Some(ast::Imports::Items(items)) = import.imports() {
                    let names = items.iter().map(|item| item.bound_name());
                    for name in names {
                        self.redefined.extend(path_function(name));
                        self.bind(name.as_str());
                    }
                }
                match import.new_name() {
                    Some(name) => self.bind(name.as_str()),
                    None if import.imports().is_none() => {
                        self.bind(import.bare_name().as_deref().unwrap_or_default());
                    }
                    None => {}
                }
                self.read_module(node, import.source());
            }
            SyntaxKind::ModuleInclude => {
                if let Some(include) = node.cast::<ast::ModuleInclude>() {
                    self.read_module(node, include.source());
                }
            }
            SyntaxKind::LetBinding => {
                // `#let image = image.with(…)` is still Typst's function.
                if let Some(binding) = node.cast::<ast::LetBinding>() {
                    self.redefined.extend(redefined_by(binding));
                    for name in binding.kind().bindings() {
                        self.bind(name.as_str());
                    }
                }
            }
            SyntaxKind::FuncCall => {
                if let Some(call) = node.cast::<ast::FuncCall>() {
                    self.read_call(node, call.callee(), call.args());
                }
            }
            SyntaxKind::SetRule => {
                if let Some(rule) = node.cast::<ast::SetRule>() {
                    self.read_call(node, rule.target(), rule.args());
                }
            }
            _ => {}
        }
    }

    /// Every path that follows a rename or move, and every one the note depends
    /// on (ADR-0024). The latter has most of those given to a function of the
    /// note's own too: `#let image(path) = std.image(path)` still reads the file.
    pub fn finish(self) -> (Vec<Link>, Vec<String>) {
        let is_typsts =
            |function: &Option<&str>| function.is_none_or(|name| !self.redefined.contains(&name));
        let paths = self.paths.into_iter();
        let paths = paths.filter(|(_, function)| is_typsts(function));
        let dependencies = self.dependencies.into_iter();
        let dependencies = dependencies.filter(|(_, function)| is_typsts(function));
        (
            paths.map(|(path, _)| path).collect(),
            dependencies.map(|(path, _)| path).collect(),
        )
    }

    /// Notes that the note calls something of its own `name`.
    fn bind(&mut self, name: &str) {
        if name == "pdf" {
            self.redefined.push("pdf");
        }
    }

    fn read_module(&mut self, node: &LinkedNode, source: ast::Expr) {
        if let Some(path) = string(source)
            // A package is not a file in the vault.
            && !path.get().starts_with('@')
        {
            self.dependencies.push((path.get().to_string(), None));
            self.add(&mut Strings::of(node), path, None);
        }
    }

    fn read_call(&mut self, node: &LinkedNode, callee: ast::Expr, args: ast::Args) {
        let Some((function, called_as)) = called_function(callee) else {
            return;
        };
        let is_positional = |arg: &ast::Arg| matches!(arg, ast::Arg::Pos(_));
        if function == "pdf.attach" && args.items().filter(is_positional).count() > 1 {
            // It gets the data too: the path is only what the file is called.
            return;
        }
        let mut strings_in = Strings::of(node);
        let mut is_first = true;
        for arg in args.items() {
            let paths = match arg {
                ast::Arg::Pos(source) if std::mem::take(&mut is_first) => match function {
                    // The text, and what is cited.
                    "raw" | "cite" => continue,
                    "bibliography" => strings(source),
                    _ => string(source).into_iter().collect(),
                },
                ast::Arg::Named(named) => match (function, named.name().as_str()) {
                    ("image", "icc") | ("raw", "theme") => {
                        string(named.expr()).into_iter().collect()
                    }
                    ("raw", "syntaxes") => strings(named.expr()),
                    // Without an extension it is one of Typst's styles.
                    ("bibliography" | "cite", "style") => string(named.expr())
                        .into_iter()
                        .filter(|style| style.get().contains('.'))
                        .collect(),
                    _ => continue,
                },
                _ => continue,
            };
            for path in paths {
                // A note's own `image` or `csv` most likely reads the file as
                // well. Its own `path` or `pdf` can be about anything.
                let unless_own = called_as.filter(|name| matches!(*name, "path" | "pdf"));
                self.dependencies.push((path.get().to_string(), unless_own));
                self.add(&mut strings_in, path, called_as);
            }
        }
    }

    /// Adds `path`, one of the `strings`.
    fn add<'a>(
        &mut self,
        strings: &mut Strings<'a>,
        path: ast::Str<'a>,
        called_as: Option<&'static str>,
    ) {
        if let Some(range) = strings.inside_quotes(path) {
            let link = Link {
                target: path.get().to_string(),
                range,
                syntax: LinkSyntax::TypstPath,
            };
            self.paths.push((link, called_as));
        }
    }
}

/// Which of [`PATH_FUNCTIONS`] `callee` is, and the name it goes by when that
/// can be another's in the note. `pdf.attach` is one too.
fn called_function(callee: ast::Expr) -> Option<(&'static str, Option<&'static str>)> {
    let access = match callee {
        ast::Expr::Ident(name) => return path_function(name).map(|name| (name, Some(name))),
        ast::Expr::FieldAccess(access) => access,
        _ => return None,
    };
    let is =
        |expr: ast::Expr, name: &str| matches!(expr, ast::Expr::Ident(it) if it.as_str() == name);
    let pdf = match access.target() {
        ast::Expr::FieldAccess(module) => {
            (is(module.target(), "std") && module.field().as_str() == "pdf").then_some(None)
        }
        target if is(target, "std") => return Some((path_function(access.field())?, None)),
        target => is(target, "pdf").then_some(Some("pdf")),
    };
    let called_as = pdf.filter(|_| access.field().as_str() == "attach")?;
    Some(("pdf.attach", called_as))
}

/// The string `expr` is.
fn string(expr: ast::Expr) -> Option<ast::Str> {
    match without_parentheses(expr) {
        ast::Expr::Str(string) => Some(string),
        _ => None,
    }
}

/// The string `expr` is, or those in the array it is.
fn strings(expr: ast::Expr) -> Vec<ast::Str> {
    match without_parentheses(expr) {
        ast::Expr::Array(items) => items
            .items()
            .filter_map(|item| match item {
                ast::ArrayItem::Pos(item) => string(item),
                ast::ArrayItem::Spread(_) => None,
            })
            .collect(),
        expr => string(expr).into_iter().collect(),
    }
}

/// Which of [`PATH_FUNCTIONS`] has this `name`.
fn path_function(name: ast::Ident) -> Option<&'static str> {
    PATH_FUNCTIONS
        .into_iter()
        .find(|function| *function == name.as_str())
}

/// Which of [`PATH_FUNCTIONS`] `binding` gives the name of to a new function.
fn redefined_by(binding: ast::LetBinding) -> Option<&'static str> {
    match binding.kind() {
        ast::LetBindingKind::Closure(name) => path_function(name),
        ast::LetBindingKind::Normal(ast::Pattern::Normal(ast::Expr::Ident(name))) => {
            let is_new = matches!(binding.init(), Some(ast::Expr::Closure(_)));
            path_function(name).filter(|_| is_new)
        }
        ast::LetBindingKind::Normal(_) => None,
    }
}

fn without_parentheses(mut expr: ast::Expr) -> ast::Expr {
    while let ast::Expr::Parenthesized(inner) = expr {
        expr = inner.expr();
    }
    expr
}

/// The vault path a dependency path points at from the note at `from`: a
/// path starting with `/` is vault-root (the vault is the Typst project
/// root), anything else is relative to `from`'s folder. `None` when it climbs
/// out of the vault.
pub fn resolve_dependency(from: &VaultPath, path: &str) -> Option<VaultPath> {
    match path.strip_prefix('/') {
        Some(rooted) => join_relative(&VaultPath::ROOT, rooted),
        None => join_relative(&from.parent().unwrap_or(VaultPath::ROOT), path),
    }
}

/// The path that points at `path` from the note at `from`, written as `old`
/// is: from the vault root, or relative, with or without a `./` in front.
pub(crate) fn path_like(old: &str, from: &VaultPath, path: &VaultPath) -> String {
    if old.starts_with('/') {
        return format!("/{path}");
    }
    let target = relative_target(from, path);
    match target.strip_prefix("./") {
        // An import that starts with `@` is one of a package.
        Some(bare) if !old.starts_with("./") && !bare.starts_with('@') => bare.to_owned(),
        _ => target,
    }
}

/// The name that the module imported by the string at `range` in `text` has to
/// keep (`as lib`) once the path it names is `new` and not `old`: a bare `#import "lib.typ"` calls
/// it after the file. `None` when nothing needs it: the note, and those that
/// `shares` says take a name from it, use neither the old name nor the new
/// one, and an import can go by the new one.
pub(crate) fn module_name_to_keep(
    text: &str,
    range: &Range<usize>,
    (old, new): (&str, &str),
    shares: impl Fn(&str) -> bool,
) -> Option<String> {
    let is_name = |name: &&str| is_ident(name);
    let (old, new) = (file_stem(old).filter(is_name)?, file_stem(new));
    if new == Some(old) {
        return None;
    }
    let new = new.filter(is_name);
    let (mut is_bare, mut is_used) = (false, false);
    walk(text, |node| match node.kind() {
        SyntaxKind::ModuleImport if node.range().contains(&range.start) => {
            if let Some(import) = node.cast::<ast::ModuleImport>()
                && let ast::Expr::Str(source) = import.source()
                && Strings::of(node).inside_quotes(source).as_ref() == Some(range)
            {
                is_bare = import.imports().is_none() && import.new_name().is_none();
            }
        }
        SyntaxKind::Ident | SyntaxKind::MathIdent => {
            let name = node.leaf_text().as_str();
            // The new name would hide what has it now, before the import too.
            if (name == old && node.offset() > range.end) || Some(name) == new {
                is_used |= match node.parent_kind() {
                    Some(SyntaxKind::FieldAccess | SyntaxKind::MathFieldAccess) => {
                        node.index() == 0
                    }
                    Some(SyntaxKind::Named) => node.index() != 0,
                    _ => true,
                };
            }
        }
        _ => {}
    });
    if !is_bare {
        return None;
    }
    let is_needed = is_used || shares(old) || new.is_none_or(shares);
    if !is_needed {
        return None;
    }
    // A file can have the name of a keyword, which nothing can use and `as`
    // can't take.
    let can_be_written = parse_code(old)
        .children()
        .next()
        .is_some_and(|name| name.kind() == SyntaxKind::Ident);
    if can_be_written {
        Some(old.to_string())
    } else {
        new.is_none().then(|| format!("{old}_"))
    }
}

/// The name of the file at `path` without its extension, as Typst has it.
fn file_stem(path: &str) -> Option<&str> {
    Path::new(path).file_stem()?.to_str()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn path(path: &str) -> VaultPath {
        VaultPath::new(path).unwrap()
    }

    #[test]
    fn imports_includes_and_images_are_dependencies() {
        let text = "#import \"/templates/base.typ\": *\n#include \"shared.typ\"\n#image(\"assets/logo.png\")\n";
        assert_eq!(
            extract_dependencies(text),
            ["/templates/base.typ", "shared.typ", "assets/logo.png"]
        );
    }

    #[test]
    fn the_files_a_note_reads_are_dependencies() {
        let text = concat!(
            "#csv(\"a.csv\") #json(\"/b.json\").x #std.read(\"c.txt\") #yaml(\"d.yaml\")\n",
            "#toml(\"e.toml\") #xml(\"f.xml\") #cbor(\"g.cbor\") #plugin(\"h.wasm\")\n",
            "#set image(icc: \"i.icc\")\n",
            "#bibliography((\"j.bib\", \"k.yml\"), style: \"l.csl\")\n",
        );
        assert_eq!(
            extract_dependencies(text),
            [
                "a.csv", "/b.json", "c.txt", "d.yaml", "e.toml", "f.xml", "g.cbor", "h.wasm",
                "i.icc", "j.bib", "k.yml", "l.csl"
            ]
        );
    }

    #[test]
    fn a_function_of_the_note_s_own_still_reads_the_file() {
        let text = "#let csv(path) = std.csv(path)\n#csv(\"a.csv\")\n";
        assert_eq!(extract_dependencies(text), ["a.csv"]);
    }

    #[test]
    fn dependencies_in_code_and_markup_both_count() {
        let text = "#{ import \"lib.typ\": a }= #image(\"pic.png\")\n";
        assert_eq!(extract_dependencies(text), ["lib.typ", "pic.png"]);
    }

    #[test]
    fn package_imports_are_skipped() {
        let text = "#import \"@preview/typst:0.1.0\"\n#import \"@preview/other\": *\n";
        assert!(extract_dependencies(text).is_empty());
    }

    #[test]
    fn comments_and_raw_text_are_not_dependencies() {
        let text = "// #import \"comment.typ\"\n```typst\n#import \"raw.typ\"\n```\n";
        assert!(extract_dependencies(text).is_empty());
    }

    #[test]
    fn a_rooted_path_is_vault_root() {
        assert_eq!(
            resolve_dependency(&path("notes/a.typ"), "/templates/base.typ"),
            Some(path("templates/base.typ"))
        );
    }

    #[test]
    fn a_rooted_path_can_have_dots() {
        assert_eq!(
            resolve_dependency(&path("notes/a.typ"), "/lib/.././base.typ"),
            Some(path("base.typ"))
        );
    }

    #[test]
    fn a_relative_path_is_relative_to_the_note_s_folder() {
        assert_eq!(
            resolve_dependency(&path("notes/a.typ"), "b.typ"),
            Some(path("notes/b.typ"))
        );
        assert_eq!(
            resolve_dependency(&path("a.typ"), "sub/b.typ"),
            Some(path("sub/b.typ"))
        );
        assert_eq!(
            resolve_dependency(&path("notes/sub/a.typ"), "../b.typ"),
            Some(path("notes/b.typ"))
        );
    }

    #[test]
    fn a_path_that_climbs_out_of_the_vault_resolves_to_nothing() {
        assert_eq!(resolve_dependency(&path("a.typ"), "../b.typ"), None);
    }
}
