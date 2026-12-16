// Modified by Rocky from Typbase (Apache-2.0), commit ddc758b: the
// `#typbase.*` stdlib and its import are removed (ADR-0017, ADR-0024), and the
// settings come from the single engine config.

//! The document prelude: the style block every compile prepends.
//!
//! `style_prelude` builds the canonical document style (theme, body text,
//! headings, links, strokes, math and raw fonts, code-block theme). The same
//! text is exposed to JS through `stylePrelude` so exports cannot drift from
//! the engine. Rocky's prelude only carries app concerns (ADR-0024): there is
//! no stdlib module and no user prelude.

use indoc::formatdoc;
use wasm_bindgen::prelude::*;

use crate::{bindings::TypstFileId, source::RenderTarget, state::TypstState, theme::ThemeColors};

/// The canonical document style: theme, body text, fonts, and the code-block
/// theme. `styled` adds the document rules for headings, links, quotes, shapes,
/// math, and code blocks. Live compiles append the render-target page config in
/// [`TypstState::prelude`]. Exports and the project mirror call it through the
/// `stylePrelude` binding, so the app and the files it writes cannot drift.
fn style_prelude(
    theme: &ThemeColors,
    text_size: f64,
    font: &str,
    math_font: &str,
    code_font: &str,
    locale: &str,
    ligatures: bool,
    kerning: bool,
    styled: bool,
) -> String {
    let h1 = text_size * 2.0;
    let h2 = text_size * 1.75;
    let h3 = text_size * 1.5;
    let h4 = text_size * 1.375;
    let h5 = text_size;
    let h6 = text_size * 0.875;

    let decorations = if styled {
        formatdoc!(
            r#"
                #show heading.where(level:1):set text(fill:theme.accent,size:{h1}pt,weight:400)
                #show heading.where(level:2):set text(fill:theme.violet,size:{h2}pt,weight:400)
                #show heading.where(level:3):set text(fill:theme.cyan,size:{h3}pt,weight:400)
                #show heading.where(level:4):set text(fill:theme.green,size:{h4}pt,weight:400)
                #show heading.where(level:5):set text(fill:theme.yellow,size:{h5}pt,weight:500)
                #show heading.where(level:6):set text(fill:theme.red,size:{h6}pt,weight:500)

                #show link:set text(fill:theme.accent)
                #show link:it=>if {ROCKY_LINK} {{it}} else {{underline(offset:0.15em,it)}}

                #show quote.where(block:true):it=>{{
                  if sys.inputs.at("target",default:"") == "html" {{
                    let quote=html.elem("blockquote",it.body)
                    if it.attribution == none {{
                      quote
                    }} else {{
                      quote+html.elem("footer",attrs:(class:"quote-attribution"),[— #it.attribution])
                    }}
                  }} else {{
                    let quote=block(
                      width:100%,
                      stroke:(left:3pt+theme.accent),
                      inset:(left:1em,right:1em,top:0.1em,bottom:0.1em),
                      above:1.5em,
                      below:1.5em,
                    )[#text(fill:theme.text-secondary,it.body)]
                    if it.attribution == none {{
                      quote
                    }} else {{
                      quote+v(0.9em,weak:true)+align(right)[— #it.attribution]
                    }}
                  }}
                }}

                #set line(stroke:theme.border)
                #set table(stroke:theme.border)
                #set circle(stroke:theme.border)
                #set ellipse(stroke:theme.border)
                #set curve(stroke:theme.border)
                #set polygon(stroke:theme.border)
                #set rect(stroke:theme.border)
                #set square(stroke:theme.border)

                #show math.equation:set text(size:1.125em)
                #show math.equation.where(block:true):set text(size:1em)
                #show math.equation.where(block:true):set par(leading:0.5em)

                #show raw:set text(size:1.125em)
                #show raw.where(block:false):it=>box(
                  fill:theme.code,
                  inset:(x:0.3em,y:0.1em),
                  radius:0.25em,
                  it,
                )
                #show raw.where(block:true):it=>block(
                  fill:theme.code,
                  stroke:1pt+theme.border,
                  inset:1em,
                  radius:0.5em,
                  width:100%,
                  it,
                )
            "#
        )
    } else {
        String::new()
    };

    formatdoc!(
        r#"
            #let theme={theme}

            #set text(fill:theme.text,size:{text_size}pt,lang:"{locale}",font:"{font}",ligatures:{ligatures},kerning:{kerning})

            #show math.equation:set text(font:"{math_font}")

            #set raw(lang:"typst",theme:"/{syntax_theme}")
            #show raw:set text(font:"{code_font}")

            #show link:it=>if {ROCKY_LINK} {{box(fill:theme.accent.transparentize(88%),outset:(x:0.15em,y:0.2em),radius:0.25em,text(fill:theme.accent,it))}} else {{it}}

            {decorations}
        "#,
        syntax_theme = theme.syntax_theme_path(),
    )
}

/// Rocky: whether the `link` element `it` is a link into the vault
/// (ADR-0021, scheme-less per ADR-0030): a string destination without a URL
/// scheme. The prelude's `show link` rule draws these as link chips, which
/// the editor finds by their href and marks resolved, missing or ambiguous.
/// Outside the app (plain Typst, no prelude) they stay ordinary links.
const ROCKY_LINK: &str =
    r#"(type(it.dest)==str and it.dest.find(regex("^[a-zA-Z][a-zA-Z0-9+.-]*:"))==none)"#;

/// Text metrics the paged renderer uses.
const PAGED_TEXT_RULES: &str = r#"#set text(top-edge:"ascender",bottom-edge:"descender")
#set par(leading:0.08em)"#;

#[comemo::track]
impl TypstState {
    /// The complete prelude for one note and render target: the canonical
    /// style block plus the render-target page config.
    pub fn prelude(&self, id: &TypstFileId, render_target: RenderTarget) -> String {
        let source_ctx = self.source_context_map.get(id).unwrap();
        let config = &self.config;

        let page_config = match render_target {
            RenderTarget::Svg => {
                formatdoc!(
                    r#"
                        #set page(fill:rgb(0,0,0,0),width:{width},height:auto,margin:0pt)
                        {PAGED_TEXT_RULES}
                    "#,
                    width = source_ctx.width,
                )
            }
            RenderTarget::Pdf => {
                formatdoc!(
                    r"
                        #set page(width:{width},height:auto,margin:16pt)
                    ",
                    width = source_ctx.width,
                )
            }
            RenderTarget::Html => {
                // `html.frame` lays out paged content inside the HTML document,
                // so it needs the same text metrics as the SVG target.
                formatdoc!(
                    r#"
                        {PAGED_TEXT_RULES}
                    "#,
                )
            }
        };

        let style = style_prelude(
            &config.theme,
            config.text_size,
            &config.font,
            config.math_font.as_ref().unwrap_or(&config.font),
            config.code_font.as_ref().unwrap_or(&config.font),
            &config.locale,
            config.ligatures,
            config.kerning,
            config.document_style,
        );

        formatdoc!(
            r#"
                {style}

                {page_config}
            "#,
        )
    }
}

#[wasm_bindgen]
impl TypstState {
    /// The style block alone, for exports and the project mirror: the same
    /// text the engine prepends, minus the render-target page config.
    #[must_use]
    #[wasm_bindgen(js_name = "stylePrelude")]
    pub fn style_prelude_export(
        theme: ThemeColors,
        text_size: f64,
        font: String,
        math_font: Option<String>,
        code_font: Option<String>,
        locale: String,
        ligatures: bool,
        kerning: bool,
        styled: bool,
    ) -> String {
        style_prelude(
            &theme,
            text_size,
            &font,
            math_font.as_deref().unwrap_or(&font),
            code_font.as_deref().unwrap_or(&font),
            &locale,
            ligatures,
            kerning,
            styled,
        )
    }
}
