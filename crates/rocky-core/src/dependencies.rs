//! Dependencies (ADR-0024): notes compose with Typst imports, and Rocky
//! tracks them. Every `#import "<path>"`, `#include "<path>"` and
//! `image("<path>")` call in a note's source is an edge to the file it names,
//! read statically with `typst-syntax` like [`crate::extract_links`] reads
//! links. The vault is the Typst project root: an import starting with `/` is
//! vault-root, anything else is relative to the importing note's folder.
//! Package imports (`@preview/...`) are not vault files and are skipped.
//! The functions that read data (`csv("<path>")`) name files the same way:
//! they are no dependencies, but all these paths follow a rename or move.

use typst_syntax::ast;
use typst_syntax::{LinkedNode, SyntaxKind};

use crate::VaultPath;
use crate::links::{Link, LinkSyntax, inside_quotes, join_relative, relative_target};
use crate::source::walk;

/// The functions whose first argument names files, besides `#import` and
/// `#include`.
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
/// each `#import "<path>"`, `#include "<path>"` and `image("<path>")` call,
/// in markup or in code. Package imports (paths starting with `@`) are
/// skipped, and so are links in comments and raw text.
pub fn extract_dependencies(text: &str) -> Vec<String> {
    let mut dependencies = Vec::new();
    walk(text, |node| {
        if let Some(call) = path_call(node).filter(|call| call.is_dependency) {
            dependencies.extend(call.paths.into_iter().map(|path| path.target));
        }
    });
    dependencies
}

/// An import, include or call to one of [`PATH_FUNCTIONS`], and the files it
/// names in string literals. A computed path is not among them.
pub(crate) struct PathCall {
    pub paths: Vec<Link>,
    /// Whether the note depends on the files (ADR-0024): it imports, includes
    /// or embeds them, rather than reading them as data.
    pub is_dependency: bool,
}

/// The call `node` is, when it is one that names files.
pub(crate) fn path_call(node: &LinkedNode) -> Option<PathCall> {
    let (source, function) = match node.kind() {
        SyntaxKind::ModuleImport => (node.cast::<ast::ModuleImport>()?.source(), None),
        SyntaxKind::ModuleInclude => (node.cast::<ast::ModuleInclude>()?.source(), None),
        SyntaxKind::FuncCall => {
            let call = node.cast::<ast::FuncCall>()?;
            let function = path_function(call.callee())?;
            let source = call.args().items().find_map(|arg| match arg {
                ast::Arg::Pos(source) => Some(source),
                _ => None,
            })?;
            (source, Some(function))
        }
        _ => return None,
    };
    let mut strings = Vec::new();
    match without_parentheses(source) {
        ast::Expr::Str(string) => strings.push(string),
        ast::Expr::Array(sources) if function == Some("bibliography") => {
            strings.extend(sources.items().filter_map(|item| match item {
                ast::ArrayItem::Pos(ast::Expr::Str(string)) => Some(string),
                _ => None,
            }));
        }
        _ => {}
    }
    let paths = strings
        .into_iter()
        // A package is not a file in the vault.
        .filter(|string| function.is_some() || !string.get().starts_with('@'))
        .filter_map(|string| {
            Some(Link {
                target: string.get().to_string(),
                range: inside_quotes(node, string)?,
                syntax: LinkSyntax::TypstPath,
            })
        })
        .collect();
    Some(PathCall {
        paths,
        is_dependency: function.is_none_or(|function| function == "image"),
    })
}

/// Which of [`PATH_FUNCTIONS`] `callee` is, by its name or as `std.image`.
fn path_function(callee: ast::Expr) -> Option<&'static str> {
    let name = match callee {
        ast::Expr::Ident(name) => name,
        ast::Expr::FieldAccess(access) => match access.target() {
            ast::Expr::Ident(module) if module.as_str() == "std" => access.field(),
            _ => return None,
        },
        _ => return None,
    };
    PATH_FUNCTIONS
        .into_iter()
        .find(|function| *function == name.as_str())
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
        Some(rooted) => VaultPath::new(rooted).ok(),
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
