//! Dependencies (ADR-0024): notes compose with Typst imports, and Rocky
//! tracks them. Every `#import "<path>"`, `#include "<path>"` and call of a
//! function that reads a file (`image("<path>")`, `csv("<path>")`) in a note's
//! source is an edge to the file it names, read statically with `typst-syntax`
//! like [`crate::extract_links`] reads links. The vault is the Typst project root: an import starting with `/` is
//! vault-root, anything else is relative to the importing note's folder.
//! Package imports (`@preview/...`) are not vault files and are skipped.
//! All these paths follow a rename or move.

use typst_syntax::ast;
use typst_syntax::{LinkedNode, SyntaxKind};

use crate::VaultPath;
use crate::links::{Link, LinkSyntax, inside_quotes, join_relative, relative_target};
use crate::source::walk;

/// The functions whose first argument names files, besides `#import` and
/// `#include`. An image's `icc` and a bibliography's `style` can name one too.
const PATH_FUNCTIONS: [&str; 10] = [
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
];

/// Every dependency path in a note's `text`, in source order: the string of
/// each `#import "<path>"`, `#include "<path>"` and call of a function that
/// reads a file, in markup or in code. Package imports (paths starting with `@`) are
/// skipped, and so are links in comments and raw text.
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
    dependencies: Vec<String>,
    /// Which of [`PATH_FUNCTIONS`] are functions of the note's own.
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
                    self.redefined.extend(names.filter_map(path_function));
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
                let binding = node.cast::<ast::LetBinding>();
                self.redefined.extend(binding.and_then(redefined_by));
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
    /// on (ADR-0024). The latter has those given to a function of the note's own
    /// too: `#let image(path) = std.image(path)` still reads the file.
    pub fn finish(self) -> (Vec<Link>, Vec<String>) {
        let is_typsts =
            |function: &Option<&str>| function.is_none_or(|name| !self.redefined.contains(&name));
        let paths = self.paths.into_iter();
        let paths = paths.filter(|(_, function)| is_typsts(function));
        (paths.map(|(path, _)| path).collect(), self.dependencies)
    }

    fn read_module(&mut self, node: &LinkedNode, source: ast::Expr) {
        if let ast::Expr::Str(path) = without_parentheses(source)
            // A package is not a file in the vault.
            && !path.get().starts_with('@')
        {
            self.add(node, path, None);
        }
    }

    fn read_call(&mut self, node: &LinkedNode, callee: ast::Expr, args: ast::Args) {
        let (function, called_as) = match callee {
            ast::Expr::Ident(name) => {
                let function = path_function(name);
                (function, function)
            }
            ast::Expr::FieldAccess(access) => match access.target() {
                ast::Expr::Ident(module) if module.as_str() == "std" => {
                    (path_function(access.field()), None)
                }
                _ => return,
            },
            _ => return,
        };
        let Some(function) = function else {
            return;
        };
        let mut is_first = true;
        for arg in args.items() {
            match arg {
                ast::Arg::Pos(source) if std::mem::take(&mut is_first) => {
                    match without_parentheses(source) {
                        ast::Expr::Str(path) => {
                            self.add(node, path, called_as);
                        }
                        ast::Expr::Array(sources) if function == "bibliography" => {
                            for source in sources.items() {
                                if let ast::ArrayItem::Pos(ast::Expr::Str(path)) = source {
                                    self.add(node, path, called_as);
                                }
                            }
                        }
                        _ => {}
                    }
                }
                ast::Arg::Named(named) => {
                    let ast::Expr::Str(path) = named.expr() else {
                        continue;
                    };
                    let is_path = match (function, named.name().as_str()) {
                        ("image", "icc") => true,
                        // Without an extension it is one of Typst's styles.
                        ("bibliography", "style") => path.get().contains('.'),
                        _ => false,
                    };
                    if is_path {
                        self.add(node, path, called_as);
                    }
                }
                _ => {}
            }
        }
    }

    /// Adds `path`, a string somewhere in `node`.
    fn add(&mut self, node: &LinkedNode, path: ast::Str, called_as: Option<&'static str>) {
        self.dependencies.push(path.get().to_string());
        if let Some(range) = inside_quotes(node, path) {
            let link = Link {
                target: path.get().to_string(),
                range,
                syntax: LinkSyntax::TypstPath,
            };
            self.paths.push((link, called_as));
        }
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
