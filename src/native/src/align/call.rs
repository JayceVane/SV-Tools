//! 多行 task/function 命名参数调用的列对齐。
//!
//! 只处理用户已经逐行书写、且每个顶层实参都是 `.name(value)` 的调用语句；
//! 单行调用、模块实例化、声明头以及含跨行实参的调用均保持原样。

use regex::Regex;
use std::sync::LazyLock;

use crate::config::FormatOptions;
use crate::source_scan;

static CALL_HEADER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^[ \t]*(?P<callee>[A-Za-z_$][A-Za-z0-9_$]*(?:[ \t]*(?:\.|::)[ \t]*[A-Za-z_$][A-Za-z0-9_$]*)*)[ \t]*\([ \t]*$",
    )
    .expect("valid task/function call header pattern")
});

/// 不是调用的语法头；避免把 `if (`、`return (` 或块声明头误当成 task 调用。
const NON_CALL_HEADS: &[&str] = &[
    "if",
    "else",
    "for",
    "foreach",
    "while",
    "repeat",
    "forever",
    "do",
    "case",
    "casex",
    "casez",
    "randcase",
    "randsequence",
    "wait",
    "return",
    "break",
    "continue",
    "assert",
    "assume",
    "cover",
    "expect",
    "restrict",
    "with",
    "begin",
    "fork",
    "join",
    "join_any",
    "join_none",
    "module",
    "macromodule",
    "interface",
    "program",
    "package",
    "class",
    "function",
    "task",
    "generate",
    "covergroup",
    "clocking",
    "checker",
    "property",
    "sequence",
    "primitive",
    "config",
    "specify",
    "modport",
    "extern",
    "pure",
    "virtual",
    "always",
    "always_ff",
    "always_comb",
    "always_latch",
    "initial",
    "final",
    "assign",
    "constraint",
];

fn is_named_binding_line(code: &str) -> bool {
    let code = code.trim();
    if !code.starts_with('.') {
        return false;
    }
    let after_dot = code[1..].trim_start();
    let name_len = after_dot
        .bytes()
        .take_while(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'$')
        .count();
    if name_len == 0 || (!after_dot.as_bytes()[0].is_ascii_alphabetic() && after_dot.as_bytes()[0] != b'_') {
        return false;
    }
    let after_name = after_dot[name_len..].trim_start();
    if !after_name.starts_with('(') {
        return false;
    }
    let open = code.len() - after_name.len();
    let Some(close) = source_scan::find_matching(code, open) else {
        return false;
    };
    let tail = code[close + 1..].trim();
    tail.is_empty() || tail == ","
}

fn leading_ws(line: &str) -> &str {
    let end = line
        .bytes()
        .take_while(|b| *b == b' ' || *b == b'\t')
        .count();
    &line[..end]
}

fn indent_level(header_indent: &str, options: &FormatOptions) -> usize {
    if options.use_tab() {
        header_indent.chars().filter(|c| *c == '\t').count()
    } else {
        header_indent.chars().filter(|c| *c == ' ').count() / options.nb_space().max(1)
    }
}

/// 对齐已经逐行书写的 task/function 命名参数调用。
/// 只调整 ASCII 水平空白；注释、字符串、嵌套表达式内容均保持原文。
pub fn align_named_calls(text: &str, options: &FormatOptions, indent: &str) -> String {
    if options.reindent_only() || !options.inst_align_port() {
        return text.to_string();
    }
    let masked = source_scan::mask_non_code(text);
    let mut spans = Vec::new();
    let mut start = 0;
    while start < text.len() {
        let end = text[start..]
            .find('\n')
            .map_or(text.len(), |offset| start + offset);
        spans.push((start, end));
        if end == text.len() {
            break;
        }
        start = end + 1;
    }
    if spans.is_empty() {
        return text.to_string();
    }

    let mut result = String::with_capacity(text.len());
    let mut line_index = 0;
    while line_index < spans.len() {
        let (line_start, line_end) = spans[line_index];
        let line = &text[line_start..line_end];
        let masked_line = &masked[line_start..line_end];
        let Some(captures) = CALL_HEADER.captures(masked_line) else {
            result.push_str(line);
            if line_end < text.len() {
                result.push('\n');
            }
            line_index += 1;
            continue;
        };
        let callee = captures.name("callee").map_or("", |m| m.as_str());
        if NON_CALL_HEADS.contains(&callee) {
            result.push_str(line);
            if line_end < text.len() {
                result.push('\n');
            }
            line_index += 1;
            continue;
        }
        let Some(open_rel) = masked_line.rfind('(') else {
            result.push_str(line);
            if line_end < text.len() {
                result.push('\n');
            }
            line_index += 1;
            continue;
        };
        let open = line_start + open_rel;
        if !text[open + 1..line_end].trim().is_empty() {
            result.push_str(line);
            if line_end < text.len() {
                result.push('\n');
            }
            line_index += 1;
            continue;
        }
        let Some(close) = source_scan::find_matching(text, open) else {
            result.push_str(line);
            if line_end < text.len() {
                result.push('\n');
            }
            line_index += 1;
            continue;
        };
        let close_line_index = spans
            .iter()
            .position(|(s, e)| close >= *s && close <= *e)
            .unwrap_or(usize::MAX);
        if close_line_index == usize::MAX || close_line_index <= line_index {
            result.push_str(line);
            if line_end < text.len() {
                result.push('\n');
            }
            line_index += 1;
            continue;
        }
        let close_line_start = spans[close_line_index].0;
        if !text[close_line_start..close].trim().is_empty() {
            result.push_str(line);
            if line_end < text.len() {
                result.push('\n');
            }
            line_index += 1;
            continue;
        }
        let inner = &text[open + 1..close];
        let masked_inner = &masked[open + 1..close];
        let mut bindings = 0usize;
        let mut valid = true;
        for masked_line in masked_inner.split('\n') {
            let code = masked_line.trim();
            if code.is_empty() {
                continue;
            }
            if !is_named_binding_line(code) {
                valid = false;
                break;
            }
            bindings += 1;
        }
        if !valid || bindings == 0 {
            result.push_str(line);
            if line_end < text.len() {
                result.push('\n');
            }
            line_index += 1;
            continue;
        }
        let header_indent = leading_ws(line);
        let level = indent_level(header_indent, options) + 1;
        let aligned = crate::align::instance::align_instance_binding(inner, level, options, indent);
        result.push_str(&text[line_start..open + 1]);
        result.push('\n');
        result.push_str(&aligned);
        result.push_str(header_indent);
        result.push(')');
        let close_line_end = spans[close_line_index].1;
        result.push_str(&text[close + 1..close_line_end]);
        if close_line_end < text.len() {
            result.push('\n');
        }
        line_index = close_line_index + 1;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aligns_multiline_named_task_call_and_is_idempotent() {
        let source = "module m;\ninitial begin\n    s.m_burst(\n        .tdata(data),\n        .tlast(last),\n        .tid(id  ),\n        .tuser(user)\n        );\nend\nendmodule\n";
        let options = FormatOptions::default();
        let output = align_named_calls(source, &options, "    ");
        assert!(output.contains("        .tdata(data),\n        .tlast(last),\n        .tid  (id  ),\n        .tuser(user)\n    );"), "{output}");
        assert_eq!(align_named_calls(&output, &options, "    "), output);
        let significant = |text: &str| {
            text.chars().filter(|ch| !ch.is_whitespace()).collect::<String>()
        };
        assert_eq!(significant(&output), significant(source));
    }

    #[test]
    fn skips_single_line_instance_and_multiline_argument_calls() {
        let options = FormatOptions::default();
        for source in [
            "s.m_burst(.tdata(data), .tid(id));\n",
            "child u_child (\n    .short(a),\n    .long_name(b)\n);\n",
            "task automatic foo (\ninput a,\ninput b\n);\n",
            "foo(\n    .short(f(\n        a,\n        b)),\n    .long(x)\n);\n",
        ] {
            assert_eq!(align_named_calls(source, &options, "    "), source);
        }
    }
}
