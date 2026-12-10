//! The MathML OneNote emits for equations, to LaTeX: `packages/importers/src/onenote/mathml-to-latex.ts`.
//!
//! The presentation-MathML subset OneNote produces: tokens, rows, fractions, scripts, roots,
//! fences, accents and simple tables. Unknown elements give their content, so a partly
//! understood formula still reads.

pub use super::xml::attribute_probes;
use super::xml::{self, XElement, XNode};
use crate::web::extract::utils::js::{is_js_whitespace, trim};

fn char_latex(c: char) -> Option<&'static str> {
    Some(match c {
        '×' => "\\times ",
        '÷' => "\\div ",
        '±' => "\\pm ",
        '∓' => "\\mp ",
        '·' | '⋅' => "\\cdot ",
        '≤' => "\\le ",
        '≥' => "\\ge ",
        '≠' => "\\neq ",
        '≈' => "\\approx ",
        '≡' => "\\equiv ",
        '∝' => "\\propto ",
        '∞' => "\\infty ",
        '−' => "-",
        '→' => "\\to ",
        '⇒' => "\\Rightarrow ",
        '⇔' => "\\Leftrightarrow ",
        '∈' => "\\in ",
        '∉' => "\\notin ",
        '⊂' => "\\subset ",
        '⊆' => "\\subseteq ",
        '∪' => "\\cup ",
        '∩' => "\\cap ",
        '∀' => "\\forall ",
        '∃' => "\\exists ",
        '¬' => "\\neg ",
        '∧' => "\\land ",
        '∨' => "\\lor ",
        '∑' => "\\sum ",
        '∏' => "\\prod ",
        '∫' => "\\int ",
        '∂' => "\\partial ",
        '∇' => "\\nabla ",
        '√' => "\\sqrt ",
        '°' => "^{\\circ}",
        'α' => "\\alpha ",
        'β' => "\\beta ",
        'γ' => "\\gamma ",
        'δ' => "\\delta ",
        'ε' => "\\varepsilon ",
        'ζ' => "\\zeta ",
        'η' => "\\eta ",
        'θ' => "\\theta ",
        'λ' => "\\lambda ",
        'μ' => "\\mu ",
        'ν' => "\\nu ",
        'ξ' => "\\xi ",
        'π' => "\\pi ",
        'ρ' => "\\rho ",
        'σ' => "\\sigma ",
        'τ' => "\\tau ",
        'φ' => "\\varphi ",
        'χ' => "\\chi ",
        'ψ' => "\\psi ",
        'ω' => "\\omega ",
        'Γ' => "\\Gamma ",
        'Δ' => "\\Delta ",
        'Θ' => "\\Theta ",
        'Λ' => "\\Lambda ",
        'Ξ' => "\\Xi ",
        'Π' => "\\Pi ",
        'Σ' => "\\Sigma ",
        'Φ' => "\\Phi ",
        'Ψ' => "\\Psi ",
        'Ω' => "\\Omega ",
        _ => return None,
    })
}

const FUNCTION_NAMES: [&str; 17] = [
    "sin", "cos", "tan", "cot", "sec", "csc", "sinh", "cosh", "tanh", "log", "ln", "exp", "lim",
    "min", "max", "det", "mod",
];

fn over_accent(text: &str) -> Option<&'static str> {
    Some(match text {
        "‾" | "¯" | "―" => "\\overline",
        "^" => "\\hat",
        "~" => "\\tilde",
        "˙" => "\\dot",
        "→" | "\u{20d7}" => "\\vec",
        _ => return None,
    })
}

fn map_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match char_latex(c) {
            Some(latex) => out.push_str(latex),
            None => out.push(c),
        }
    }
    out
}

/// `nodeChildren`: whitespace-only text between elements would shift positional operands.
fn children(el: &XElement) -> Vec<&XNode> {
    el.children
        .iter()
        .filter(|c| !matches!(c, XNode::Text(t) if trim(t).is_empty()))
        .collect()
}

fn text_content(nodes: &[&XNode]) -> String {
    let mut out = String::new();
    for node in nodes {
        match node {
            XNode::Text(t) => out.push_str(t),
            XNode::Element(el) => out.push_str(&text_content(&children(el))),
        }
    }
    out
}

fn braced(value: &str) -> String {
    format!("{{{}}}", trim(value))
}

fn convert_list(nodes: &[&XNode]) -> String {
    nodes.iter().map(|n| convert(n)).collect()
}

/// The `i`-th operand converted, `""` when absent.
fn operand(converted: &[String], i: usize) -> &str {
    converted.get(i).map_or("", String::as_str)
}

fn tagged<'a>(nodes: &[&'a XNode], tag: &str) -> Vec<&'a XElement> {
    nodes
        .iter()
        .filter_map(|n| match n {
            XNode::Element(el) if el.name == tag => Some(el),
            _ => None,
        })
        .collect()
}

fn convert(node: &XNode) -> String {
    let el = match node {
        XNode::Text(t) => return map_text(t),
        XNode::Element(el) => el,
    };
    let kids = children(el);
    let ops = || kids.iter().map(|k| convert(k)).collect::<Vec<_>>();
    match el.name.as_str() {
        "mi" => {
            let text = text_content(&kids);
            let text = trim(&text);
            if FUNCTION_NAMES.contains(&text) {
                format!("\\{text} ")
            } else {
                map_text(text)
            }
        }
        "mn" | "ms" | "mo" => map_text(trim(&text_content(&kids))),
        "mtext" => {
            let text = text_content(&kids);
            let mut escaped = String::with_capacity(text.len());
            for c in text.chars() {
                if matches!(c, '%' | '#' | '&') {
                    escaped.push('\\');
                }
                escaped.push(c);
            }
            let trimmed = trim(&escaped);
            if trimmed.is_empty() {
                " ".into()
            } else {
                format!("\\text{{{trimmed}}}")
            }
        }
        "mspace" => " ".into(),
        "mfrac" => {
            let o = ops();
            format!("\\frac{}{}", braced(operand(&o, 0)), braced(operand(&o, 1)))
        }
        "msup" => {
            let o = ops();
            format!("{}^{}", braced(operand(&o, 0)), braced(operand(&o, 1)))
        }
        "msub" => {
            let o = ops();
            format!("{}_{}", braced(operand(&o, 0)), braced(operand(&o, 1)))
        }
        "msubsup" => {
            let o = ops();
            let (base, sub, sup) = (operand(&o, 0), operand(&o, 1), operand(&o, 2));
            format!("{}_{}^{}", braced(base), braced(sub), braced(sup))
        }
        "munderover" => {
            let o = ops();
            let (base, under, over) = (operand(&o, 0), operand(&o, 1), operand(&o, 2));
            format!("{}_{}^{}", trim(base), braced(under), braced(over))
        }
        "msqrt" => format!("\\sqrt{}", braced(&convert_list(&kids))),
        "mroot" => {
            let o = ops();
            format!("\\sqrt[{}]{}", trim(operand(&o, 1)), braced(operand(&o, 0)))
        }
        "mfenced" => {
            let open = el.attr("open").unwrap_or("(");
            let close = el.attr("close").unwrap_or(")");
            let separator = trim(el.attr("separators").unwrap_or(","))
                .chars()
                .next()
                // `charAt(0)` of an astral character is its lone high surrogate, saved as U+FFFD.
                .map_or(',', |c| if c.len_utf16() > 1 { '\u{FFFD}' } else { c })
                .to_string();
            let open = if open == "{" { "\\{" } else { open };
            let close = if close == "}" { "\\}" } else { close };
            format!("\\left{open}{}\\right{close}", ops().join(&separator))
        }
        "mover" => {
            let over_text = kids.get(1).map(|o| text_content(&[o])).unwrap_or_default();
            let base = kids.first().map(|b| convert(b)).unwrap_or_default();
            match over_accent(trim(&over_text)) {
                Some(accent) => format!("{accent}{}", braced(&base)),
                None => {
                    let over = kids.get(1).map(|o| convert(o)).unwrap_or_default();
                    format!("\\overset{}{}", braced(&over), braced(&base))
                }
            }
        }
        "munder" => {
            let under_text = kids.get(1).map(|u| text_content(&[u])).unwrap_or_default();
            let base = kids.first().map(|b| convert(b)).unwrap_or_default();
            if trim(&under_text) == "_" {
                return format!("\\underline{}", braced(&base));
            }
            let under = kids.get(1).map(|u| convert(u)).unwrap_or_default();
            format!("\\underset{}{}", braced(&under), braced(&base))
        }
        "mtable" => {
            let rows: Vec<String> = tagged(&kids, "mtr")
                .into_iter()
                .map(|row| {
                    let cells: Vec<String> = tagged(&children(row), "mtd")
                        .into_iter()
                        .map(|cell| trim(&convert_list(&children(cell))).to_owned())
                        .collect();
                    cells.join(" & ")
                })
                .collect();
            format!("\\begin{{matrix}}{}\\end{{matrix}}", rows.join(" \\\\ "))
        }
        "semantics" => {
            let presentation: Vec<&XNode> = kids
                .iter()
                .copied()
                .filter(|k| {
                    !matches!(k, XNode::Element(e) if e.name == "annotation" || e.name == "annotation-xml")
                })
                .collect();
            convert_list(&presentation)
        }
        "annotation" | "annotation-xml" => String::new(),
        _ => convert_list(&kids),
    }
}

/// `mathmlToLatex`: the LaTeX of a `<math>` element's outer XML (no `$`), or `None` when it is
/// not well-formed or gives nothing.
pub fn mathml_to_latex(mathml: &str) -> Option<String> {
    if !xml::is_valid(mathml) {
        return None;
    }
    let parsed = xml::parse(mathml)?;
    let top: Vec<&XNode> = parsed.iter().collect();
    let latex = convert_list(&top);
    let mut collapsed = String::with_capacity(latex.len());
    let mut in_space = false;
    for c in latex.chars() {
        if is_js_whitespace(c) {
            if !in_space {
                collapsed.push(' ');
            }
            in_space = true;
        } else {
            collapsed.push(c);
            in_space = false;
        }
    }
    let latex = trim(&collapsed);
    (!latex.is_empty()).then(|| latex.to_owned())
}
