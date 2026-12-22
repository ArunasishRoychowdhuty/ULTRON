use std::collections::BTreeMap;
use std::fmt::Write as _;

#[derive(Debug, Clone, PartialEq)]
pub enum Val {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Val>),
    Obj(BTreeMap<String, Val>),
}

impl Val {
    pub fn obj<const N: usize>(pairs: [(&str, Val); N]) -> Self {
        let mut map = BTreeMap::new();
        for (k, v) in pairs {
            map.insert(k.to_string(), v);
        }
        Val::Obj(map)
    }

    pub fn get(&self, k: &str) -> Option<&Val> {
        match self {
            Val::Obj(m) => m.get(k),
            _ => None,
        }
    }

    pub fn get_mut(&mut self, k: &str) -> Option<&mut Val> {
        match self {
            Val::Obj(m) => m.get_mut(k),
            _ => None,
        }
    }

    pub fn set(&mut self, k: impl Into<String>, v: Val) {
        if let Val::Obj(m) = self {
            m.insert(k.into(), v);
        }
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Val::Str(s) => Some(s.as_str()),
            _ => None,
        }
    }

    pub fn get_str(&self, k: &str) -> Option<&str> {
        self.get(k).and_then(|v| match v {
            Val::Str(s) => Some(s.as_str()),
            _ => None,
        })
    }

    pub fn get_string_lossy(&self, k: &str) -> String {
        match self.get(k) {
            Some(Val::Str(s)) => s.clone(),
            Some(Val::Num(n)) => {
                if (*n - n.round()).abs() < 1e-9 && *n >= i64::MIN as f64 && *n <= i64::MAX as f64 {
                    (*n as i64).to_string()
                } else {
                    n.to_string()
                }
            }
            Some(Val::Bool(b)) => b.to_string(),
            _ => String::new(),
        }
    }

    pub fn get_bool(&self, k: &str) -> Option<bool> {
        match self.get(k) {
            Some(Val::Bool(b)) => Some(*b),
            Some(Val::Num(n)) => Some(*n != 0.0),
            _ => None,
        }
    }

    pub fn get_i64(&self, k: &str) -> Option<i64> {
        match self.get(k) {
            Some(Val::Num(n)) => Some(*n as i64),
            Some(Val::Str(s)) => s.trim().parse::<i64>().ok(),
            _ => None,
        }
    }

    pub fn get_f64(&self, k: &str) -> Option<f64> {
        match self.get(k) {
            Some(Val::Num(n)) => Some(*n),
            Some(Val::Str(s)) => s.trim().parse::<f64>().ok(),
            _ => None,
        }
    }

    pub fn parse(input: &str) -> Result<Val, String> {
        let mut p = Parser { b: input.as_bytes(), i: 0 };
        p.skip_ws();
        let v = p.parse_val()?;
        p.skip_ws();
        if p.i != p.b.len() {
            return Err("trailing characters after JSON".into());
        }
        Ok(v)
    }

    pub fn to_json_string(&self) -> String {
        let mut out = String::with_capacity(256);
        self.write_to(&mut out);
        out
    }

    fn write_to(&self, out: &mut String) {
        match self {
            Val::Null => out.push_str("null"),
            Val::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
            Val::Num(n) => {
                if !n.is_finite() {
                    out.push_str("null");
                } else if (*n - n.trunc()).abs() == 0.0 && *n >= -9007199254740991.0 && *n <= 9007199254740991.0 {
                    let _ = write!(out, "{}", *n as i64);
                } else {
                    let _ = write!(out, "{}", n);
                }
            }
            Val::Str(s) => write_json_str(out, s),
            Val::Arr(arr) => {
                out.push('[');
                for (idx, v) in arr.iter().enumerate() {
                    if idx > 0 {
                        out.push(',');
                    }
                    v.write_to(out);
                }
                out.push(']');
            }
            Val::Obj(map) => {
                out.push('{');
                for (idx, (k, v)) in map.iter().enumerate() {
                    if idx > 0 {
                        out.push(',');
                    }
                    write_json_str(out, k);
                    out.push(':');
                    v.write_to(out);
                }
                out.push('}');
            }
        }
    }
}

impl From<&str> for Val {
    fn from(s: &str) -> Self {
        Val::Str(s.to_string())
    }
}

impl From<String> for Val {
    fn from(s: String) -> Self {
        Val::Str(s)
    }
}

impl From<bool> for Val {
    fn from(b: bool) -> Self {
        Val::Bool(b)
    }
}

impl From<i64> for Val {
    fn from(n: i64) -> Self {
        Val::Num(n as f64)
    }
}

impl From<i32> for Val {
    fn from(n: i32) -> Self {
        Val::Num(n as f64)
    }
}

impl From<usize> for Val {
    fn from(n: usize) -> Self {
        Val::Num(n as f64)
    }
}

impl From<f64> for Val {
    fn from(n: f64) -> Self {
        Val::Num(n)
    }
}

fn write_json_str(out: &mut String, s: &str) {
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\x08' => out.push_str("\\b"),
            '\x0c' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

struct Parser<'a> {
    b: &'a [u8],
    i: usize,
}

impl<'a> Parser<'a> {
    fn skip_ws(&mut self) {
        while self.i < self.b.len() && matches!(self.b[self.i], b' ' | b'\t' | b'\r' | b'\n') {
            self.i += 1;
        }
    }

    fn peek(&self) -> Option<u8> {
        self.b.get(self.i).copied()
    }

    fn expect(&mut self, ch: u8) -> Result<(), String> {
        if self.peek() == Some(ch) {
            self.i += 1;
            Ok(())
        } else {
            Err(format!("expected '{}' at {}", ch as char, self.i))
        }
    }

    fn parse_val(&mut self) -> Result<Val, String> {
        self.skip_ws();
        match self.peek() {
            Some(b'n') => {
                if self.b[self.i..].starts_with(b"null") {
                    self.i += 4;
                    Ok(Val::Null)
                } else {
                    Err("invalid null".into())
                }
            }
            Some(b't') => {
                if self.b[self.i..].starts_with(b"true") {
                    self.i += 4;
                    Ok(Val::Bool(true))
                } else {
                    Err("invalid true".into())
                }
            }
            Some(b'f') => {
                if self.b[self.i..].starts_with(b"false") {
                    self.i += 5;
                    Ok(Val::Bool(false))
                } else {
                    Err("invalid false".into())
                }
            }
            Some(b'"') => self.parse_str().map(Val::Str),
            Some(b'[') => self.parse_arr(),
            Some(b'{') => self.parse_obj(),
            Some(b'-' | b'0'..=b'9') => self.parse_num(),
            _ => Err(format!("unexpected byte at {}", self.i)),
        }
    }

    fn parse_hex4(&mut self) -> Result<u16, String> {
        if self.i + 4 > self.b.len() {
            return Err("truncated unicode escape".into());
        }
        let s = std::str::from_utf8(&self.b[self.i..self.i + 4]).map_err(|_| "bad utf8")?;
        let v = u16::from_str_radix(s, 16).map_err(|_| "bad hex")?;
        self.i += 4;
        Ok(v)
    }

    fn parse_str(&mut self) -> Result<String, String> {
        self.expect(b'"')?;
        let mut s = String::new();
        while self.i < self.b.len() {
            let c = self.b[self.i];
            if c == b'"' {
                self.i += 1;
                return Ok(s);
            }
            if c == b'\\' {
                self.i += 1;
                let esc = *self.b.get(self.i).ok_or("truncated escape")?;
                self.i += 1;
                match esc {
                    b'"' => s.push('"'),
                    b'\\' => s.push('\\'),
                    b'/' => s.push('/'),
                    b'b' => s.push('\x08'),
                    b'f' => s.push('\x0c'),
                    b'n' => s.push('\n'),
                    b'r' => s.push('\r'),
                    b't' => s.push('\t'),
                    b'u' => {
                        let u1 = self.parse_hex4()?;
                        if (0xD800..=0xDBFF).contains(&u1) && self.b.get(self.i..self.i + 2) == Some(b"\\u") {
                            self.i += 2;
                            let u2 = self.parse_hex4()?;
                            let cp = 0x10000 + (((u1 as u32 - 0xD800) << 10) | (u2 as u32 - 0xDC00));
                            if let Some(ch) = char::from_u32(cp) {
                                s.push(ch);
                            }
                        } else if let Some(ch) = char::from_u32(u1 as u32) {
                            s.push(ch);
                        }
                    }
                    other => s.push(other as char),
                }
            } else if c < 0x80 {
                s.push(c as char);
                self.i += 1;
            } else {
                let tail = std::str::from_utf8(&self.b[self.i..]).map_err(|_| "invalid utf8")?;
                let ch = tail.chars().next().ok_or("eof")?;
                s.push(ch);
                self.i += ch.len_utf8();
            }
        }
        Err("unterminated string".into())
    }

    fn parse_num(&mut self) -> Result<Val, String> {
        let start = self.i;
        if self.peek() == Some(b'-') {
            self.i += 1;
        }
        while matches!(self.peek(), Some(b'0'..=b'9')) {
            self.i += 1;
        }
        if self.peek() == Some(b'.') {
            self.i += 1;
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.i += 1;
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.i += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.i += 1;
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.i += 1;
            }
        }
        let s = std::str::from_utf8(&self.b[start..self.i]).map_err(|_| "bad num")?;
        let n = s.parse::<f64>().map_err(|_| format!("bad number: {s}"))?;
        Ok(Val::Num(n))
    }

    fn parse_arr(&mut self) -> Result<Val, String> {
        self.expect(b'[')?;
        let mut items = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.i += 1;
            return Ok(Val::Arr(items));
        }
        loop {
            items.push(self.parse_val()?);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.i += 1,
                Some(b']') => {
                    self.i += 1;
                    return Ok(Val::Arr(items));
                }
                _ => return Err("expected ',' or ']'".into()),
            }
        }
    }

    fn parse_obj(&mut self) -> Result<Val, String> {
        self.expect(b'{')?;
        let mut map = BTreeMap::new();
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.i += 1;
            return Ok(Val::Obj(map));
        }
        loop {
            self.skip_ws();
            let k = self.parse_str()?;
            self.skip_ws();
            self.expect(b':')?;
            let v = self.parse_val()?;
            map.insert(k, v);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.i += 1,
                Some(b'}') => {
                    self.i += 1;
                    return Ok(Val::Obj(map));
                }
                _ => return Err("expected ',' or '}'".into()),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_bilingual_json() {
        let orig = Val::obj([
            ("cmd", "type_text".into()),
            ("text", "আমি\nULTRON \"v3\" 🚀".into()),
            ("count", 42.into()),
            ("ok", true.into()),
        ]);
        let enc = orig.to_json_string();
        let dec = Val::parse(&enc).unwrap();
        assert_eq!(dec, orig);
    }
}
