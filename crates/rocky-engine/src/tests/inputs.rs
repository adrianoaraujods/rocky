// Modified by Rocky from Typbase (Apache-2.0), commit ddc758b: Typbase's page
// and workspace inputs are gone; only the reason and target remain.

//! `sys.inputs`: the host values a compile can read.

use crate::tests::harness;

#[test]
fn set_inputs_reaches_sys_inputs() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");

        return;
    }

    let mut state = harness::state();
    state.set_inputs("test".into(), "html".into());

    let id = harness::page(&mut state, "inputs");
    let text = concat!(
        "#assert(sys.inputs.reason == \"test\")\n",
        "#assert(sys.inputs.target == \"html\")\n",
        "\nOK\n",
    );

    let render = harness::compile(&mut state, &id, text);
    assert!(render.diagnostics.is_empty(), "{:?}", render.diagnostics);
}

#[test]
fn later_inputs_replace_earlier_ones() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");

        return;
    }

    let mut state = harness::state();
    state.set_inputs("test".into(), "html".into());
    state.set_inputs("render".into(), "paged".into());

    let id = harness::page(&mut state, "inputs-replaced");
    let text = concat!(
        "#assert(sys.inputs.reason == \"render\")\n",
        "#assert(sys.inputs.target == \"paged\")\n",
        "#assert(sys.inputs.at(\"page\", default: none) == none)\n",
        "\nOK\n",
    );

    let render = harness::compile(&mut state, &id, text);
    assert!(render.diagnostics.is_empty(), "{:?}", render.diagnostics);
}
