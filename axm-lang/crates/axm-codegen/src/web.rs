//! Reactive Web HTML/CSS/JS bundle backend for AXM v4.0 (`axm-codegen`).

use axm_parser::{Decl, Expr, Module, ViewNode};
use std::collections::BTreeMap;
use std::fmt::Write;
use std::path::Path;

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn title_for(module: &Module) -> String {
    for d in &module.decls {
        if let Decl::App { name, .. } = d {
            return name.clone();
        }
    }
    for d in &module.decls {
        if let Decl::View { name, .. } = d {
            return name.clone();
        }
    }
    Path::new(&module.file)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("AXM App")
        .to_string()
}

fn bind_signals(text: &str) -> String {
    let mut out = String::new();
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '{' {
            let start = i + 1;
            let mut end = start;
            while end < chars.len() && chars[end] != '}' {
                end += 1;
            }
            if end < chars.len() {
                let name: String = chars[start..end].iter().collect();
                let trimmed = name.trim();
                if !trimmed.is_empty()
                    && trimmed
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '_')
                {
                    let _ = write!(out, "<span data-axm-bind=\"{trimmed}\"></span>");
                    i = end + 1;
                    continue;
                }
            }
        }
        match chars[i] {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            c => out.push(c),
        }
        i += 1;
    }
    out
}

fn format_signal_init(expr: &Expr) -> String {
    match expr {
        Expr::Int { raw, .. } | Expr::Float { raw, .. } => raw.replace('_', ""),
        Expr::Bool { value, .. } => if *value { "true" } else { "false" }.to_string(),
        Expr::Str { raw, .. } => {
            let inner = raw
                .strip_prefix('"')
                .and_then(|s| s.strip_suffix('"'))
                .unwrap_or(raw);
            format!("\"{}\"", inner.replace('"', "\\\""))
        }
        _ => "0".to_string(),
    }
}

/// Emits a self-contained reactive HTML/CSS/JS bundle.
pub fn emit_web_html(module: &Module) -> String {
    let title = title_for(module);
    let mut vars: BTreeMap<String, String> = BTreeMap::new();
    vars.insert("bg".to_string(), "#121214".to_string());
    vars.insert("surface".to_string(), "#18181b".to_string());
    vars.insert("accent".to_string(), "#e5a93c".to_string());
    vars.insert("text".to_string(), "#f4f4f5".to_string());
    vars.insert("radius".to_string(), "10px".to_string());

    for d in &module.decls {
        if let Decl::Theme { tokens, .. } = d {
            for (k, v) in tokens {
                vars.insert(k.clone(), v.clone());
            }
        }
    }

    let mut css_vars = String::new();
    for (k, v) in &vars {
        let _ = writeln!(css_vars, "  --axm-{k}: {v};");
    }

    let mut body_html = String::new();
    let mut signals_js = String::new();
    let mut events_js = String::new();
    let mut btn_idx = 0usize;

    for d in &module.decls {
        if let Decl::View { name, nodes, .. } = d {
            let _ = writeln!(body_html, "<section class=\"axm-view\" data-view=\"{name}\">");
            for node in nodes {
                match node {
                    ViewNode::State { name, init, .. } => {
                        let _ = writeln!(
                            signals_js,
                            "const {name} = axmSignal({});",
                            format_signal_init(init)
                        );
                        let _ = writeln!(
                            signals_js,
                            "{name}.sub((v) => document.querySelectorAll('[data-axm-bind=\"{name}\"]').forEach((el) => {{ el.textContent = String(v); }}));"
                        );
                    }
                    ViewNode::Heading { value, .. } => {
                        let _ = writeln!(body_html, "  <h1>{}</h1>", bind_signals(value));
                    }
                    ViewNode::Text { value, .. } => {
                        let _ = writeln!(body_html, "  <p>{}</p>", bind_signals(value));
                    }
                    ViewNode::Input { value, .. } => {
                        let _ = writeln!(
                            body_html,
                            "  <input type=\"text\" placeholder=\"{}\" />",
                            escape_html(value)
                        );
                    }
                    ViewNode::Button {
                        label, on_click, ..
                    } => {
                        let id = format!("axm-btn-{btn_idx}");
                        btn_idx += 1;
                        let _ = writeln!(
                            body_html,
                            "  <button id=\"{id}\" type=\"button\">{}</button>",
                            escape_html(label)
                        );
                        if let Some(handler) = on_click {
                            let _ = writeln!(
                                events_js,
                                "document.getElementById('{id}')?.addEventListener('click', () => {{ /* {handler} */ }});"
                            );
                        }
                    }
                    ViewNode::List { source, .. } => {
                        let _ = writeln!(
                            body_html,
                            "  <ul data-source=\"{}\"></ul>",
                            escape_html(source)
                        );
                    }
                    _ => {}
                }
            }
            let _ = writeln!(body_html, "</section>");
        }
    }

    if body_html.is_empty() {
        let _ = writeln!(
            body_html,
            "<section class=\"axm-view\"><h1>{}</h1><p>Compiled by AXM-LANG v4.0</p></section>",
            escape_html(&title)
        );
    }

    format!(
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>{}</title>
<style>
:root {{
{css_vars}}}
body {{ margin: 0; font-family: system-ui, sans-serif; background: var(--axm-bg); color: var(--axm-text); padding: 2rem; }}
.axm-view {{ max-width: 720px; margin: 0 auto; background: var(--axm-surface); padding: 1.5rem; border-radius: var(--axm-radius); }}
button {{ background: var(--axm-accent); color: #121214; border: 0; padding: 0.6rem 1.1rem; border-radius: 6px; font-weight: 600; cursor: pointer; }}
</style>
</head>
<body>
{body_html}<script>
function axmSignal(init) {{
  let val = init;
  const subs = [];
  return {{
    get: () => val,
    set: (next) => {{ val = next; subs.forEach((fn) => fn(val)); }},
    sub: (fn) => {{ subs.push(fn); fn(val); }}
  }};
}}
{signals_js}{events_js}</script>
</body>
</html>
"#,
        escape_html(&title)
    )
}
