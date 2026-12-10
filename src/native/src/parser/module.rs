use regex::Regex;
use std::collections::HashMap;

const MAX_INTERFACE_MEMBER_WIDTH: usize = 1 << 20;

use crate::config::GadgetOptions;
use crate::source_scan;

/// 代码生成需要的模块头与输入控制事实；不进行预处理或详细化。
pub struct ModuleInfo {
    pub name: String,
    pub ports: Vec<Port>,
    pub params: Vec<Param>,
    pub clocks: Vec<String>,
    pub resets: Vec<String>,
    /// 异步控制事件沿给出的有效电平；true表示低有效，冲突沿不作推断。
    pub reset_polarities: HashMap<String, bool>,
}

#[derive(Debug, Clone)]
pub struct Port {
    pub direction: String,
    pub size: String,
    pub name: String,
    /// 接口端口的信号声明宽度（如 `logic [31:0] m_tdata`）；普通端口为 None。
    pub declared_size: Option<String>,
    /// 接口端口（如 `axis_if.master m`）：接口名与 modport；位向量端口为 None。
    pub interface: Option<InterfaceType>,
}

#[derive(Debug, Clone)]
pub struct InterfaceType {
    pub name: String,
    pub modport: Option<String>,
}

#[derive(Debug, Clone)]
pub struct Param {
    pub kind: String,
    pub ptype: String,
    pub name: String,
    pub value: String,
}

/// 解析首个模块；括号不匹配或头部不完整时返回None，不把参数猜成端口。
pub fn parse_module(text: &str, options: &GadgetOptions) -> Option<ModuleInfo> {
    parse_module_checked(text, options).ok()
}

/// 模板生成入口；不支持的接口明确返回错误，禁止静默省略端口或猜测位宽。
pub fn parse_module_checked(text: &str, options: &GadgetOptions) -> Result<ModuleInfo, String> {
    let cleaned = crate::parser::comments::clean_comment(text);
    let masked = syntax_mask(&cleaned);
    let declaration =
        Regex::new(r"\bmodule\s+(?:(?:automatic|static)\s+)?(?P<name>[a-zA-Z_$][\w$]*)").unwrap();
    let header = declaration
        .captures(&masked)
        .ok_or("未找到可解析的module声明")?;
    let module = header.name("name").unwrap().as_str().to_string();
    let mut cursor = source_scan::next_code_offset(&cleaned, header.get(0).unwrap().end());
    let mut params = Vec::new();
    if cleaned.as_bytes().get(cursor) == Some(&b'#') {
        cursor = source_scan::next_code_offset(&cleaned, cursor + 1);
        if cleaned.as_bytes().get(cursor) != Some(&b'(') {
            return Err("模块参数列表缺少左括号".into());
        }
        let end = source_scan::find_matching(&masked, cursor).ok_or("模块参数或端口括号不完整")?;
        parse_param(&cleaned[cursor + 1..end], "parameter", &mut params)?;
        cursor = source_scan::next_code_offset(&cleaned, end + 1);
    }
    let mut ports = Vec::new();
    if cleaned.as_bytes().get(cursor) == Some(&b'(') {
        let end = source_scan::find_matching(&masked, cursor).ok_or("模块参数或端口括号不完整")?;
        parse_ports(&cleaned[cursor + 1..end], &mut ports)?;
        cursor = source_scan::next_code_offset(&cleaned, end + 1);
    }
    if cleaned.as_bytes().get(cursor) != Some(&b';') {
        return Err("模块头不完整或包含暂不支持的接口语法".into());
    }
    let body_start = cursor + 1;
    let body_end = Regex::new(r"\bendmodule\b")
        .unwrap()
        .find(&masked[body_start..])
        .ok_or("模块缺少endmodule")?
        .start()
        + body_start;
    let body = &cleaned[body_start..body_end];
    let body_mask = mask_nested_scopes(&masked[body_start..body_end]);

    // 非ANSI端口只补全模块头已有名称；子程序形参不新增模块接口。
    for found in Regex::new(r"\b(?:input|output|inout)\b[^;]*;")
        .unwrap()
        .find_iter(&body_mask)
    {
        let mut declarations = Vec::new();
        parse_ports(
            body[found.start()..found.end()].trim_end_matches(';'),
            &mut declarations,
        )?;
        for declaration in declarations {
            if let Some(port) = ports.iter_mut().find(|port| port.name == declaration.name) {
                port.direction = declaration.direction;
                port.size = declaration.size;
            }
        }
    }
    for found in Regex::new(r"\b(?:parameter|localparam)\b[^;]*;")
        .unwrap()
        .find_iter(&body_mask)
    {
        parse_param(
            body[found.start()..found.end()].trim_end_matches(';'),
            "parameter",
            &mut params,
        )?;
    }
    complete_port_declarations(body, &body_mask, &mut ports)?;
    // 接口实例声明不是过程块：用原文扫描，遮罩结果会把 `#(...)` 当作行内指令抹掉。
    interface_instances(body, &mut ports);
    if let Some(port) = ports
        .iter()
        .find(|port| {
            port.direction.is_empty()
                && !port.interface.as_ref().is_some_and(|interface| interface.modport.is_some())
        })
    {
        return Err(format!(
            "无法生成模板：端口{}缺少可解析的input/output/inout声明；接口或modport暂不支持",
            port.name
        ));
    }
    let (clocks, resets, reset_polarities) = get_clock_reset(body, &ports, options);
    Ok(ModuleInfo {
        name: module,
        ports,
        params,
        clocks,
        resets,
        reset_polarities,
    })
}

fn syntax_mask(text: &str) -> String {
    // 宏名按原文保留；只遮住反引号，避免同一行的后续括号/逗号被当成整行指令。
    source_scan::mask_non_code(&text.replace('`', " "))
}

/// 分隔位置来自共享平衡扫描，参数字符串与宏名始终从原文切片。
fn split_declarations(text: &str, separator: char) -> Vec<&str> {
    let masked = syntax_mask(text);
    let mut cursor = 0;
    source_scan::split_top_level(&masked, separator)
        .into_iter()
        .map(|part| {
            let source = &text[cursor..cursor + part.len()];
            cursor += part.len() + separator.len_utf8();
            source
        })
        .collect()
}

fn unsupported_param(declaration: &str) -> String {
    let snippet: String = declaration.chars().take(160).collect();
    format!("无法生成模板：暂不支持参数声明 `{snippet}`；不能省略数组、类型参数或不完整的参数")
}

fn parse_param(text: &str, prefix: &str, params: &mut Vec<Param>) -> Result<(), String> {
    if text.trim().is_empty() {
        return Ok(());
    }
    let declaration = Regex::new(r"(?s)^\s*(?:(?P<kind>parameter|localparam)\s+)?(?P<type>.*?)(?P<name>[a-zA-Z_$][\w$]*)\s*$").unwrap();
    let mut inherited_type = String::new();
    let mut kind = prefix.to_string();
    for part in split_declarations(text, ',') {
        let parts = split_declarations(part, '=');
        if parts.len() < 2 {
            return Err(unsupported_param(part));
        }
        let left = parts[0];
        let captures = declaration
            .captures(left)
            .ok_or_else(|| unsupported_param(part))?;
        let ptype = captures.name("type").unwrap().as_str().trim();
        if let Some(keyword) = captures.name("kind") {
            kind = keyword.as_str().to_string();
            inherited_type = ptype.to_string();
        } else if !ptype.is_empty() {
            inherited_type = ptype.to_string();
        }
        if !inherited_type.is_empty()
            && port_size(&inherited_type).is_none()
            && !matches!(
                inherited_type.as_str(),
                "string" | "real" | "realtime" | "shortreal"
            )
        {
            return Err(unsupported_param(part));
        }
        let value = part[left.len() + 1..].trim();
        if value.is_empty() {
            return Err(unsupported_param(part));
        }
        params.push(Param {
            kind: kind.clone(),
            ptype: inherited_type.clone(),
            name: captures.name("name").unwrap().as_str().to_string(),
            value: value.to_string(),
        });
    }
    Ok(())
}

fn unsupported_port(declaration: &str) -> String {
    let snippet: String = declaration.chars().take(160).collect();
    format!("无法生成模板：暂不支持端口声明 `{snippet}`；数组、接口或用户类型需要先转换为明确的位向量接口")
}

fn parse_ports(text: &str, ports: &mut Vec<Port>) -> Result<(), String> {
    if text.trim().is_empty() {
        return Ok(());
    }
    let direction = Regex::new(r"\b(input|output|inout)\b").unwrap();
    let identifier = Regex::new(r"(?P<name>[a-zA-Z_$][\w$]*)\s*$").unwrap();
    let mut current_direction = String::new();
    let mut size = String::new();
    let mut current_interface: Option<InterfaceType> = None;
    for part in split_declarations(text, ',') {
        let declaration = split_declarations(part, '=')[0].trim();
        let name = identifier
            .captures(declaration)
            .and_then(|captures| captures.name("name"))
            .ok_or_else(|| unsupported_port(declaration))?;
        let prefix = &declaration[..name.start()];
        let found_direction = direction.find(prefix);
        let ptype = if let Some(found) = found_direction {
            current_interface = None;
            current_direction = found.as_str().to_string();
            if !prefix[..found.start()].trim().is_empty() {
                return Err(unsupported_port(declaration));
            }
            &prefix[found.end()..]
        } else {
            prefix
        };
        // 接口端口不能声明方向（Vivado: VRFC 10-8369）；方向由 modport 决定，这里给出可操作的提示。
        if found_direction.is_some() {
            if current_direction.is_empty() {
                return Err(unsupported_port(declaration));
            }
            if let Some(value) = port_size(ptype) {
                size = value;
            } else if let Some(interface) = interface_type(ptype) {
                let suggested = interface
                    .modport
                    .clone()
                    .map(|modport| format!("{}.{}", interface.name, modport))
                    .unwrap_or_else(|| interface.name.clone());
                return Err(format!(
                    "无法生成模板：端口声明 `{}` 无法解析；接口端口不能声明方向（方向由 modport 决定，应写成 `{} {}`），其他用户类型或数组请先转换为明确的位向量接口",
                    declaration.trim(),
                    suggested,
                    name.as_str()
                ));
            } else {
                return Err(unsupported_port(declaration));
            }
        } else if let Some(interface) = interface_type(ptype).or_else(|| {
            if ptype.trim().is_empty() {
                current_interface.clone()
            } else {
                None
            }
        }) {
            current_interface = Some(interface.clone());
            size = interface
                .modport
                .clone()
                .map(|modport| format!("{}.{}", interface.name, modport))
                .unwrap_or_else(|| interface.name.clone());
            ports.push(Port {
                direction: interface_direction(&interface, current_direction.as_str()),
                size: size.clone(),
                name: name.as_str().to_string(),
                declared_size: None,
                interface: Some(interface),
            });
            continue;
        } else if !ptype.trim().is_empty() {
            current_interface = None;
            if current_direction.is_empty() {
                return Err(unsupported_port(declaration));
            }
            size = port_size(ptype).ok_or_else(|| unsupported_port(declaration))?;
        }
        ports.push(Port {
            direction: current_direction.clone(),
            size: size.clone(),
            name: name.as_str().to_string(),
            declared_size: None,
            interface: None,
        });
    }
    Ok(())
}

/// 只对已知的 master/slave 名称保留既有生成约定；其他 modport 不猜测方向。
fn interface_direction(interface: &InterfaceType, inherited: &str) -> String {
    match interface.modport.as_deref() {
        Some("master") => "input".to_string(),
        Some("slave") => "output".to_string(),
        Some(_) => String::new(),
        None => inherited.to_string(),
    }
}

/// 接口端口只接受 `iface` 或 `iface.modport`；方向与类型关键字混用时返回None，交由位向量解析或明确拒绝。
fn interface_type(prefix: &str) -> Option<InterfaceType> {
    let words: Vec<&str> = prefix.split_whitespace().collect();
    if words.is_empty() {
        return None;
    }
    let mut name = None;
    let mut modport = None;
    for word in words {
        if matches!(word, "wire" | "reg" | "logic" | "bit" | "var" | "signed" | "unsigned") {
            continue;
        }
        let (left, right) = match word.split_once('.') {
            Some((left, right)) => (left, Some(right)),
            None => (word, None),
        };
        let identifier = Regex::new(r"^[a-zA-Z_][\w$]*$").unwrap();
        if !identifier.is_match(left) || right.is_some_and(|right| !identifier.is_match(right)) {
            return None;
        }
        // 内建类型不是接口，交给 port_size 处理或按不支持拒绝。
        if matches!(
            left,
            "bit" | "logic" | "reg" | "wire" | "byte" | "shortint" | "int" | "longint"
                | "integer" | "time" | "real" | "shortreal" | "realtime" | "string"
                | "chandle" | "event" | "void"
        ) {
            return None;
        }
        if name.is_some() {
            return None;
        }
        name = Some(left.to_string());
        modport = right.map(|right| right.to_string());
    }
    Some(InterfaceType {
        name: name?,
        modport,
    })
}

/// 当前Port模型只表达位向量；明确builtin整数按标准固定宽度映射，其余类型拒绝猜测。
fn port_size(prefix: &str) -> Option<String> {
    let prefix_mask = syntax_mask(prefix);
    let mut masked = prefix_mask.clone().into_bytes();
    let mut ranges = Vec::new();
    let mut cursor = 0;
    while let Some(offset) = prefix_mask[cursor..].find('[') {
        let open = cursor + offset;
        let close = source_scan::find_matching(&prefix_mask, open)?;
        ranges.push(prefix[open..=close].to_string());
        masked[open..=close].fill(b' ');
        cursor = close + 1;
    }
    let remaining = String::from_utf8(masked).ok()?;
    let words: Vec<_> = remaining.split_whitespace().collect();
    if words.iter().any(|word| {
        !matches!(
            *word,
            "wire"
                | "reg"
                | "logic"
                | "bit"
                | "var"
                | "signed"
                | "unsigned"
                | "integer"
                | "int"
                | "byte"
                | "shortint"
                | "longint"
                | "time"
        )
    }) {
        return None;
    }
    let integer_types: Vec<_> = words
        .iter()
        .filter(|word| {
            matches!(
                **word,
                "integer" | "int" | "byte" | "shortint" | "longint" | "time"
            )
        })
        .collect();
    if integer_types.len() > 1 {
        return None;
    }
    let mut signed = words.contains(&"signed");
    if let Some(kind) = integer_types.first() {
        if !ranges.is_empty() {
            return None;
        }
        let width = match **kind {
            "byte" => 8,
            "shortint" => 16,
            "longint" | "time" => 64,
            _ => 32,
        };
        ranges.push(format!("[{}:0]", width - 1));
        signed |= **kind != "time" && !words.contains(&"unsigned");
    }
    let mut result = if signed {
        vec!["signed".to_string()]
    } else {
        Vec::new()
    };
    result.extend(ranges);
    Some(result.join(" "))
}

/// 只让模块层声明参与补全；过程块、生成块和子程序的局部名称不能覆盖接口。
fn mask_nested_scopes(masked: &str) -> String {
    let keywords = Regex::new(r"\b(?:initial|final|always|always_ff|always_comb|always_latch|if|else|for|begin|end|fork|join|join_any|join_none|task|endtask|function|endfunction|generate|endgenerate|case|casex|casez|endcase|class|endclass)\b").unwrap();
    let label = Regex::new(r"^\s*:\s*[a-zA-Z_$][\w$]*").unwrap();
    let mut result = masked.as_bytes().to_vec();
    let mut stack = Vec::new();
    let mut start = 0;
    let mut pending = None;
    for found in keywords.find_iter(masked) {
        if stack.is_empty() {
            pending = pending.filter(|start| {
                source_scan::split_top_level(&masked[*start..found.start()], ';').len() == 1
            });
            if matches!(
                found.as_str(),
                "initial"
                    | "final"
                    | "always"
                    | "always_ff"
                    | "always_comb"
                    | "always_latch"
                    | "if"
                    | "else"
                    | "for"
            ) {
                pending = pending.or(Some(found.start()));
            }
        }
        let closing = match found.as_str() {
            "begin" => Some("end"),
            "fork" => Some("join"),
            "task" => Some("endtask"),
            "function" => Some("endfunction"),
            "generate" => Some("endgenerate"),
            "case" | "casex" | "casez" => Some("endcase"),
            "class" => Some("endclass"),
            _ => None,
        };
        if let Some(closing) = closing {
            if stack.is_empty() {
                start = pending.take().unwrap_or(found.start());
            }
            stack.push(closing);
        } else if stack.last().is_some_and(|expected| {
            *expected == found.as_str()
                || *expected == "join" && matches!(found.as_str(), "join_any" | "join_none")
        }) {
            stack.pop();
            if stack.is_empty() {
                let end = label
                    .find(&masked[found.end()..])
                    .map_or(found.end(), |label| found.end() + label.end());
                result[start..end].fill(b' ');
            }
        }
    }
    if !stack.is_empty() {
        result[start..].fill(b' ');
    }
    String::from_utf8(result).expect("ASCII掩码保持UTF-8")
}

fn complete_port_declarations(body: &str, masked: &str, ports: &mut [Port]) -> Result<(), String> {
    let skip = Regex::new(r"^(?:input|output|inout|parameter|localparam|assign|always|always_ff|always_comb|always_latch|initial|final|for|if|typedef|import|export|defparam|assert|assume|cover)\b").unwrap();
    let declaration = Regex::new(
        r"(?s)^(?P<type>.*?)(?P<name>[a-zA-Z_$][\w$]*)\s*(?P<suffix>(?:\[[^\]]*\]\s*)*)$",
    )
    .unwrap();
    let mut cursor = 0;
    for statement in source_scan::split_top_level(masked, ';') {
        let leading = statement.len() - statement.trim_start().len();
        let source = &body[cursor + leading..cursor + statement.len()];
        cursor += statement.len() + 1;
        if source.trim().is_empty() || skip.is_match(statement.trim_start()) {
            continue;
        }
        let mut inherited_type = String::new();
        for part in split_declarations(source, ',') {
            let left = split_declarations(part, '=')[0].trim();
            let Some(capture) = declaration.captures(left) else {
                continue;
            };
            let ptype = capture.name("type").unwrap().as_str().trim();
            if !ptype.is_empty() {
                inherited_type = ptype.to_string();
            }
            let name = capture.name("name").unwrap().as_str();
            let Some(port) = ports.iter_mut().find(|port| port.name == name) else {
                continue;
            };
            // 接口端口的方向由接口/modport 决定，不被模块体内的同名声明覆盖。
            if port.interface.is_some() {
                continue;
            }
            // 裸名称不是独立声明；模块赋值等语句也不能被当成类型信息。
            if inherited_type.is_empty() {
                continue;
            }
            if !capture.name("suffix").unwrap().as_str().trim().is_empty() {
                return Err(unsupported_port(left));
            }
            let size = port_size(&inherited_type).ok_or_else(|| unsupported_port(left))?;
            if size.contains('[') {
                port.size = size;
            } else if size == "signed" && !port.size.starts_with("signed") {
                port.size = format!("signed {}", port.size).trim_end().to_string();
            }
        }
    }
    Ok(())
}

/// 模块体内 `axis_if #(...) m(.aclk(clk), .aresetn(rst_n));` 实例声明提供接口端口的成员连接；
/// 通过参数表达式按接口参数默认值求值得到成员位宽，未知参数明确留空而不是猜测。
/// 模块体内 interface 实例声明（axis_if #(...) m(.aclk(clk));）提供接口端口的成员连接：
fn interface_instances(body: &str, ports: &mut [Port]) {
    for statement in source_scan::split_top_level(body, ';') {
        let text = statement.trim();
        if text.is_empty() {
            continue;
        }
        let Some((iface, params, inst, connections)) = interface_instance(text) else {
            continue;
        };
        let Some(port) = ports
            .iter_mut()
            .find(|port| port.name == inst && port.interface.as_ref().is_some_and(|i| i.name == iface))
        else {
            continue;
        };
        let values = interface_arguments(params);
        let members: Vec<String> = members_of(iface)
            .into_iter()
            .filter_map(|(member, width)| {
                // 成员宽度未知（如 TDATA_W 由更深层参数推导）时只声明显式连接的成员，
                // 宽度交给使用处按接口实参自行声明，避免猜出错误的位宽。
                let width = eval_width(width, &values);
                let signal = connections.iter().find(|(name, _)| name == member);
                let leaf = match signal {
                    Some((_, signal)) => split_simple_name(signal)?,
                    None => {
                        // 未连接的成员仅在宽度已知时按成员名补声明；宽度未知交由使用处自行声明。
                        width?;
                        member
                    }
                };
                let width = width?;
                if width == 0 || width > MAX_INTERFACE_MEMBER_WIDTH {
                    return None;
                }
                Some(format!("{leaf} [{}:0]", width - 1))
            })
            .collect();
        if !members.is_empty() && port.declared_size.is_none() {
            port.declared_size = Some(members.join("; "));
        }
    }
}

/// 识别 iface [#(params)] inst (connections)；返回接口名、参数实参、实例名与 .member(signal) 连接。
fn interface_instance(text: &str) -> Option<(&str, &str, &str, Vec<(String, String)>)> {
    let bytes = text.as_bytes();
    let mut cursor = skip_space(bytes, 0);
    let iface_end = scan_identifier(bytes, cursor)?;
    let iface = &text[cursor..iface_end];
    cursor = skip_space(bytes, iface_end);
    let mut params = "";
    if bytes.get(cursor) == Some(&b'#') {
        cursor = skip_space(bytes, cursor + 1);
        let close = source_scan::find_matching(text, cursor)?;
        params = &text[cursor + 1..close];
        cursor = skip_space(bytes, close + 1);
    }
    let inst_end = scan_identifier(bytes, cursor)?;
    let inst = &text[cursor..inst_end];
    cursor = skip_space(bytes, inst_end);
    if bytes.get(cursor) != Some(&b'(') {
        return None;
    }
    let close = source_scan::find_matching(text, cursor)?;
    Some((iface, params, inst, member_connections(&text[cursor + 1..close])))
}

/// 分层名的最后一段；带下标/表达式等复杂连接不参与声明，避免生成非法标识符。
fn split_simple_name(signal: &str) -> Option<&str> {
    let leaf = signal.trim().rsplit('.').next()?.trim();
    let valid = !leaf.is_empty()
        && !leaf.as_bytes()[0].is_ascii_digit()
        && leaf
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '$');
    valid.then_some(leaf)
}

fn skip_space(bytes: &[u8], mut cursor: usize) -> usize {
    while bytes.get(cursor).is_some_and(|byte| byte.is_ascii_whitespace()) {
        cursor += 1;
    }
    cursor
}

fn scan_identifier(bytes: &[u8], start: usize) -> Option<usize> {
    let mut cursor = start;
    while bytes
        .get(cursor)
        .is_some_and(|byte| byte.is_ascii_alphanumeric() || *byte == b'_' || *byte == b'$')
    {
        cursor += 1;
    }
    (cursor > start).then_some(cursor)
}

/// 按顶层逗号切分 .member(signal) 连接列表。
fn member_connections(text: &str) -> Vec<(String, String)> {
    let mut result = Vec::new();
    for part in source_scan::split_top_level(text, ',') {
        let Some(rest) = part.trim().strip_prefix('.') else {
            continue;
        };
        let Some((name, value)) = rest.split_once('(') else {
            continue;
        };
        result.push((
            name.trim().to_string(),
            value.trim().trim_end_matches(')').trim().to_string(),
        ));
    }
    result
}

fn interface_arguments(text: &str) -> HashMap<String, String> {
    // 形参是 .NAME(value)，不是 NAME=value。
    source_scan::split_top_level(text, ',')
        .into_iter()
        .filter_map(|value| {
            let rest = value.trim().strip_prefix('.')?;
            let (name, inner) = rest.split_once('(')?;
            Some((name.trim().to_string(), inner.trim().trim_end_matches(')').trim().to_string()))
        })
        .collect()
}

/// 接口成员位宽只认识标准 AXIS 成员与常见参数运算；其余返回 None，由调用方留空。
fn members_of(iface: &str) -> Vec<(&'static str, &'static str)> {
    if !iface.to_ascii_lowercase().contains("axis") {
        return Vec::new();
    }
    vec![
        ("tdata", "TDATA_W"),
        ("tkeep", "TDATA_W/8"),
        ("tstrb", "TDATA_W/8"),
        ("tlast", "1"),
        ("tid", "TID_W"),
        ("tdest", "TDEST_W"),
        ("tuser", "TUSER_W"),
        ("twakeup", "1"),
    ]
}

fn eval_width(expr: &str, values: &HashMap<String, String>) -> Option<usize> {
    let expr = expr.trim();
    // `.TDATA_W(DATA_WIDTH)` 传入的是模块参数名：先解析到形参对应的常量再求值。
    if let Some(value) = values.get(expr) {
        return value.parse::<usize>().ok();
    }
    if let Ok(number) = expr.parse::<usize>() {
        return Some(number);
    }
    let (dividend, divisor) = expr.split_once('/').unwrap_or((expr, "1"));
    let dividend = values.get(dividend.trim())?.parse::<usize>().ok()?;
    let divisor = divisor.trim().parse::<usize>().ok()?;
    if divisor == 0 {
        return None;
    }
    Some(dividend / divisor)
}

fn is_reset_name(name: &str) -> bool {
    Regex::new(r"(?i)(?:^|_)(?:a?rst|a?reset|srst|sreset)n?(?:_|$)")
        .unwrap()
        .is_match(name)
}
fn is_clock_name(name: &str) -> bool {
    Regex::new(r"(?i)(?:^|_)(?:clk|clock)(?:_|$)")
        .unwrap()
        .is_match(name)
}

fn get_clock_reset(
    text: &str,
    ports: &[Port],
    options: &GadgetOptions,
) -> (Vec<String>, Vec<String>, HashMap<String, bool>) {
    let inputs: Vec<_> = ports
        .iter()
        .filter(|port| port.direction == "input")
        .map(|port| port.name.as_str())
        .collect();
    let mut clocks = Vec::new();
    let mut resets = Vec::new();
    let mut edges: HashMap<String, Option<bool>> = HashMap::new();
    let masked = syntax_mask(text);
    let process = Regex::new(r"\balways(?:_ff)?\s*@\s*\(").unwrap();
    let event = Regex::new(r"\b(posedge|negedge)\s*\(?\s*([a-zA-Z_$][\w$]*)").unwrap();
    for found in process.find_iter(&masked) {
        let open = found.end() - 1;
        let Some(close) = source_scan::find_matching(&masked, open) else {
            continue;
        };
        let mut has_clock = false;
        for capture in event.captures_iter(&masked[open + 1..close]) {
            let name = capture.get(2).unwrap().as_str();
            if !inputs.contains(&name) {
                continue;
            }
            let configured_reset = options
                .reset()
                .iter()
                .chain(options.sreset())
                .any(|reset| reset == name);
            let configured_clock = options.clock().iter().any(|clock| clock == name);
            if configured_reset
                || is_reset_name(name)
                || has_clock && !configured_clock && !is_clock_name(name)
            {
                resets.push(name.to_string());
                let low = capture.get(1).unwrap().as_str() == "negedge";
                edges
                    .entry(name.to_string())
                    .and_modify(|existing| {
                        if *existing != Some(low) {
                            *existing = None;
                        }
                    })
                    .or_insert(Some(low));
            } else {
                clocks.push(name.to_string());
                has_clock = true;
            }
        }
    }
    for name in inputs {
        if options
            .reset()
            .iter()
            .chain(options.sreset())
            .any(|reset| reset == name)
            || is_reset_name(name)
        {
            resets.push(name.to_string());
        } else if options.clock().iter().any(|clock| clock == name) || is_clock_name(name) {
            clocks.push(name.to_string());
        }
    }
    clocks.retain(|clock| !resets.contains(clock));
    clocks.sort();
    clocks.dedup();
    resets.sort();
    resets.dedup();
    (
        clocks,
        resets,
        edges
            .into_iter()
            .filter_map(|(name, low)| low.map(|low| (name, low)))
            .collect(),
    )
}

#[cfg(test)]
mod param_dbg {
    use super::*;
    use crate::config::GadgetOptions;
    #[test]
    fn test_param_no_keyword_in_ptype() {
        // normalize 后参数表单行、片段带前导空格——ptype 不得残留 parameter 关键字
        let text = "module sfifo #(\n    parameter DATA_WIDTH = 8,\n    parameter DEPTH = 4\n) (\n    input i_clk\n);\nendmodule\n";
        let info = parse_module(text, &GadgetOptions::default()).unwrap();
        assert_eq!(info.params.len(), 2, "params: {:?}", info.params);
        for p in &info.params {
            assert!(p.ptype.is_empty(), "ptype 残留关键字: {:?}", p);
        }
        assert_eq!(info.params[0].name, "DATA_WIDTH");
        assert_eq!(info.params[1].name, "DEPTH");
    }
}

#[cfg(test)]
mod release_tests {
    use super::*;

    #[test]
    fn nested_parameter_values_do_not_become_ports() {
        let source = r#"module nested #(parameter W=$clog2(16), parameter PAIR={8'd1,8'd2}, parameter LABEL="a,b)")(input clk, input [W-1:0] d, output [W-1:0] q); assign q=d; endmodule"#;
        let info = parse_module(source, &GadgetOptions::default()).unwrap();
        assert_eq!(
            info.ports
                .iter()
                .map(|p| p.name.as_str())
                .collect::<Vec<_>>(),
            ["clk", "d", "q"]
        );
        assert_eq!(
            info.params
                .iter()
                .map(|p| p.name.as_str())
                .collect::<Vec<_>>(),
            ["W", "PAIR", "LABEL"]
        );
        assert_eq!(info.params[1].value, "{8'd1,8'd2}");
        assert_eq!(info.params[2].value, "\"a,b)\"");
    }

    #[test]
    fn inherited_parameter_type_survives_nested_commas() {
        let info = parse_module(
            "module typed #(parameter integer A=1, B=$clog2(8), parameter C=3)(input d); endmodule",
            &GadgetOptions::default(),
        )
        .unwrap();
        assert_eq!(
            info.params
                .iter()
                .map(|p| p.ptype.as_str())
                .collect::<Vec<_>>(),
            ["integer", "integer", ""]
        );
    }

    #[test]
    fn always_ff_negative_clock_and_positive_reset_are_distinct() {
        let info = parse_module("module sample(input sample_clk, input rst, input d, output logic q); always_ff @(negedge sample_clk or posedge rst) if(rst) q<=0; else q<=d; endmodule", &GadgetOptions::default()).unwrap();
        assert_eq!(info.clocks, ["sample_clk"]);
        assert_eq!(info.resets, ["rst"]);
    }

    #[test]
    fn configured_output_controls_are_never_driven() {
        let mut options = GadgetOptions::default();
        options.clock = Some(vec!["clk_out".into()]);
        options.reset = Some(vec!["reset_out".into()]);
        let info = parse_module("module source(input d, output clk_out, output reset_out); assign clk_out=d; assign reset_out=d; endmodule", &options).unwrap();
        assert!(info.clocks.is_empty());
        assert!(info.resets.is_empty());
    }

    #[test]
    fn header_macros_keep_following_parameters_and_ports() {
        let source = "module macro_defaults #(parameter W=`WIDTH, parameter PAIR={`A,`B})(input [W-1:0] d, output [W-1:0] q); assign q=d; endmodule";
        let info = parse_module(source, &GadgetOptions::default()).unwrap();
        assert_eq!(info.params.len(), 2);
        assert_eq!(info.params[0].value, "`WIDTH");
        assert_eq!(info.params[1].value, "{`A,`B}");
        assert_eq!(
            info.ports
                .iter()
                .map(|port| port.name.as_str())
                .collect::<Vec<_>>(),
            ["d", "q"]
        );
    }

    #[test]
    fn semicolon_url_and_spaces_inside_parameters_are_preserved() {
        let source = r#"module literals #(parameter LABEL="https://example.invalid/a;  b)")(input d, output q); assign q=d; endmodule"#;
        let info = parse_module(source, &GadgetOptions::default()).unwrap();
        assert_eq!(info.params[0].value, "\"https://example.invalid/a;  b)\"");
        assert_eq!(info.ports.len(), 2);
    }

    #[test]
    fn interface_ports_keep_their_interface_and_modport() {
        let info = parse_module(
            "module axis_afifo #(parameter W=8)(input logic clk, axis_if.master m, axis_if.slave s); endmodule",
            &GadgetOptions::default(),
        )
        .unwrap();
        let names: Vec<_> = info.ports.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, ["clk", "m", "s"]);
        let bus = &info.ports[1];
        // modport 决定连接方向：master 驱动，slave 接收。
        assert_eq!(bus.direction, "input");
        assert_eq!(info.ports[2].direction, "output");
        assert_eq!(bus.size, "axis_if.master");
        assert_eq!(bus.interface.as_ref().unwrap().name, "axis_if");
        assert_eq!(
            bus.interface.as_ref().unwrap().modport.as_deref(),
            Some("master")
        );
        // 接口名不带 modport 也按接口处理，不当作位向量类型。
        let plain = parse_module("module m2(input clk, axi_if bus); endmodule", &GadgetOptions::default()).unwrap();
        assert_eq!(plain.ports[1].size, "axi_if");
        assert!(plain.ports[1].interface.is_some());
        // 接口端口不能声明方向（Vivado VRFC 10-8369），拒绝时给出改写提示。
        for declaration in ["input axis_if.slave s", "input logic [7:0] mem [0:3]"] {
            let source = format!("module unsupported({declaration}); endmodule");
            assert!(parse_module(&source, &GadgetOptions::default()).is_none(), "{declaration}");
        }
        let error = match parse_module_checked(
            "module bad(input axis_if.slave s); endmodule",
            &GadgetOptions::default(),
        ) {
            Ok(_) => panic!("带方向的接口端口应被拒绝"),
            Err(error) => error,
        };
        assert!(error.contains("不能声明方向"), "{error}");
        assert!(error.contains("axis_if.slave s"), "{error}");
    }

    #[test]
    fn interface_port_lists_keep_types_and_unknown_modports() {
        let source = "module demo(axis_if.master m, n, input logic clk, my_if.sink bus, output logic ready); endmodule";
        let info = parse_module_checked(source, &GadgetOptions::default()).unwrap();
        assert_eq!(
            info.ports.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(),
            ["m", "n", "clk", "bus", "ready"]
        );
        for port in &info.ports[..2] {
            assert_eq!(port.direction, "input");
            assert_eq!(port.size, "axis_if.master");
            assert_eq!(port.interface.as_ref().unwrap().modport.as_deref(), Some("master"));
        }
        assert!(info.ports[2].interface.is_none());
        assert_eq!(info.ports[2].direction, "input");
        assert_eq!(info.ports[3].direction, "");
        assert_eq!(info.ports[3].size, "my_if.sink");
        assert_eq!(info.ports[3].interface.as_ref().unwrap().modport.as_deref(), Some("sink"));
        assert!(info.ports[4].interface.is_none());
        assert_eq!(info.ports[4].direction, "output");
        assert!(parse_module_checked("module plain(my_type bus); endmodule", &GadgetOptions::default()).is_err());
    }

    #[test]
    fn unsupported_interfaces_fail_closed_instead_of_dropping_ports() {
        for declaration in [
            "input logic [7:0] mem [0:3]",
            "input pkg::type_t d",
            "input real value",
        ] {
            let source = format!("module unsupported({declaration}); endmodule");
            assert!(
                parse_module(&source, &GadgetOptions::default()).is_none(),
                "{declaration}"
            );
        }
    }

    #[test]
    fn builtin_integer_ports_keep_their_full_width_and_signedness() {
        let info = parse_module(
            "module integers(input int d, input byte unsigned b, output longint q); endmodule",
            &GadgetOptions::default(),
        )
        .unwrap();
        assert_eq!(
            info.ports
                .iter()
                .map(|port| port.size.as_str())
                .collect::<Vec<_>>(),
            ["signed [31:0]", "[7:0]", "signed [63:0]"]
        );
    }

    #[test]
    fn subprogram_formals_cannot_overwrite_module_port_declarations() {
        let source = "module shadow(d,q); input [7:0] d; output [7:0] q; task sample; input [1:0] d; endtask function logic f; input [2:0] q; f=1; endfunction assign q=d; endmodule";
        let info = parse_module(source, &GadgetOptions::default()).unwrap();
        assert_eq!(
            info.ports
                .iter()
                .map(|port| (port.direction.as_str(), port.size.as_str()))
                .collect::<Vec<_>>(),
            [("input", "[7:0]"), ("output", "[7:0]")]
        );
    }

    #[test]
    fn packed_macro_ranges_are_preserved_without_expanding_macros() {
        let info = parse_module(
            "module macro_ports(input [`WIDTH-1:0] d, output [1:0][`WIDTH-1:0] q); endmodule",
            &GadgetOptions::default(),
        )
        .unwrap();
        assert_eq!(info.ports[0].size, "[`WIDTH-1:0]");
        assert_eq!(info.ports[1].size, "[1:0] [`WIDTH-1:0]");
    }

    #[test]
    fn non_ansi_separate_net_declarations_keep_width_sign_and_multiple_names() {
        let source = "module separated(d,q,r); input [7:0] d; output [7:0] q,r; wire signed [7:0] q,r; assign q=d; assign r=d; endmodule";
        let info = parse_module(source, &GadgetOptions::default()).unwrap();
        assert_eq!(
            info.ports
                .iter()
                .map(|port| port.size.as_str())
                .collect::<Vec<_>>(),
            ["[7:0]", "signed [7:0]", "signed [7:0]"]
        );
    }

    #[test]
    fn module_declaration_completion_ignores_nested_local_variables() {
        let source = "module scopes(d,q); input [7:0] d; output [7:0] q; reg [7:0] q; initial begin : local_block reg [1:0] q; q=0; end task sample; reg [2:0] q; endtask assign q=d; endmodule";
        let info = parse_module(source, &GadgetOptions::default()).unwrap();
        assert_eq!(info.ports[1].size, "[7:0]");
        let after_process = "module late(d,q); input [7:0] d; output [7:0] q; initial begin : inner reg [1:0] q; q=0; end wire [7:0] q; assign q=d; endmodule";
        let info = parse_module(after_process, &GadgetOptions::default()).unwrap();
        assert_eq!(info.ports[1].size, "[7:0]");
    }

    #[test]
    fn unsupported_split_port_types_and_parameters_fail_closed() {
        for source in [
            "module m(q); output q; wire [7:0] q [0:3]; endmodule",
            "module m(q); output q; pkg::type_t q; endmodule",
            "module p #(parameter integer A[0:1]='{1,2})(input d, output q); assign q=d; endmodule",
            "module p #(parameter type T=logic)(input d, output q); assign q=d; endmodule",
            "module p #(parameter A=1, B)(input d, output q); assign q=d; endmodule",
        ] {
            assert!(
                parse_module(source, &GadgetOptions::default()).is_none(),
                "{source}"
            );
        }
    }
}
