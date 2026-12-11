//! Dependencies (ADR-0024): notes compose with Typst imports, and Rocky
//! tracks them. Every `#import "<path>"`, `#include "<path>"` and
//! `image("<path>")` call in a note's source is an edge to the file it names,
//! read statically with `typst-syntax` like [`crate::extract_links`] reads
//! links. The vault is the Typst project root: an import starting with `/` is
//! vault-root, anything else is relative to the importing note's folder.
//! Package imports (`@preview/...`) are not vault files and are skipped.

use typst_syntax::ast;
use typst_syntax::{LinkedNode, Source, SyntaxKind};

use crate::VaultPath;
use crate::links::join_relative;

/// Every dependency path in a note's `text`, in source order: the string of
/// each `#import "<path>"`, `#include "<path>"` and `image("<path>")` call,
/// in markup or in code. Package imports (paths starting with `@`) are
/// skipped, and so are links in comments and raw text.
pub fn extract_dependencies(text: &str) -> Vec<String> {
    // A detached source numbers its spans, so a node can be found by span.
    let source = Source::detached(text);
    let mut deps = Vec::new();
    let mut stack = vec![LinkedNode::new(source.root())];
    while let Some(node) = stack.pop() {
        let found = match node.kind() {
            SyntaxKind::ModuleImport => node
                .cast::<ast::ModuleImport>()
                .and_then(|import| string_source(&import.source())),
            SyntaxKind::ModuleInclude => node
                .cast::<ast::ModuleInclude>()
                .and_then(|include| string_source(&include.source())),
            SyntaxKind::FuncCall => image_call(&node),
            _ => None,
        };
        if let Some(path) = found.filter(|path| !path.starts_with('@')) {
            deps.push(path);
        }
        let mut children: Vec<_> = node.children().collect();
        children.reverse();
        stack.extend(children);
    }
    deps
}

/// The string an import or include source points at, when it is a literal
/// string rather than an expression.
fn string_source(expr: &ast::Expr) -> Option<String> {
    match expr {
        ast::Expr::Str(string) => Some(string.get().as_str().to_owned()),
        _ => None,
    }
}

/// The path a call to `image` embeds, when its first positional argument is
/// a string literal.
fn image_call(node: &LinkedNode) -> Option<String> {
    let call = node.cast::<ast::FuncCall>()?;
    let ast::Expr::Ident(callee) = call.callee() else {
        return None;
    };
    if callee.as_str() != "image" {
        return None;
    }
    call.args().items().find_map(|arg| match arg {
        ast::Arg::Pos(ast::Expr::Str(path)) => Some(path.get().as_str().to_owned()),
        _ => None,
    })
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
