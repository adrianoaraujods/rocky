use typst_syntax::{LinkedNode, parse};

use crate::state::{highlight_class, link_text};

fn classes(text: &str) -> Vec<(String, &'static str)> {
    let root = parse(text);
    let mut found = Vec::new();
    let mut stack = vec![LinkedNode::new(&root)];

    while let Some(node) = stack.pop() {
        if let Some(class) = highlight_class(&node) {
            found.push((node.leaf_text().to_string(), class.css_class()));
        }
        stack.extend(node.children());
    }

    found
}

fn has(classes: &[(String, &str)], text: &str, class: &str) -> bool {
    classes
        .iter()
        .any(|(leaf, tag)| leaf == text && *tag == class)
}

fn tagged(classes: &[(String, &str)], text: &str) -> bool {
    classes.iter().any(|(leaf, _)| leaf == text)
}

#[test]
fn math_numbers_get_the_number_tag() {
    let found = classes("$x + 42$");
    assert!(has(&found, "42", "typ-num"));
    assert!(!has(&found, "x", "typ-num"));
}

#[test]
fn markup_numbers_stay_untagged() {
    assert!(!has(&classes("42"), "42", "typ-num"));
}

#[test]
fn single_letter_variables_get_the_variable_class() {
    assert!(has(&classes("$x$"), "x", "typ-math-var"));
}

#[test]
fn math_operators_and_brackets_stay_untagged() {
    let found = classes("$x + (y) [z] {w} = 2, 3; !$");

    for leaf in ["+", "(", ")", "[", "]", "{", "}", "=", ",", ";", "!"] {
        assert!(!tagged(&found, leaf), "{leaf} should stay untagged");
    }
}

#[test]
fn multi_letter_math_names_keep_their_tag() {
    assert!(has(&classes("$sin x$"), "sin", "typ-pol"));
}

/// The texts that `text` shows as links through a `link(…)` call.
fn link_texts(text: &str) -> Vec<&str> {
    let root = parse(text);
    let mut found = Vec::new();
    let mut stack = vec![LinkedNode::new(&root)];

    while let Some(node) = stack.pop() {
        found.extend(link_text(&node).map(|range| &text[range]));
        stack.extend(node.children());
    }

    found
}

#[test]
fn the_text_of_a_link_call_is_found() {
    assert_eq!(link_texts("#link(\"Ideas\")[to *ideas*]"), ["to *ideas*"]);
    assert_eq!(link_texts("#link(\"Ideas\", [to ideas])"), ["to ideas"]);
    assert_eq!(link_texts("#link(\"Ideas\")"), ["Ideas"]);
}

#[test]
fn only_the_text_of_a_link_call_is_found() {
    assert!(link_texts("#link(\"Ideas\", image(\"a.png\"))").is_empty());
    assert!(link_texts("#link(\"Ideas\")[]").is_empty());
    assert!(link_texts("#emph[link]").is_empty());
}
