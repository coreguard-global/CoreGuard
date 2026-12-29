// Package vfma implements the strict JSON parser (restricted profile),
// the restricted canonicalizer, and the SHA-256 digest of canonical JSON.
// Ported from examples/vaultfire-model-a/verify.mjs.
package vfma

import (
	"encoding/hex"
	"fmt"
	"sort"
	"strings"
)

// ---------- errors ----------

type jsonError struct{ code string }

func (e *jsonError) Error() string { return e.code }

func fail(code string) error { return &jsonError{code: code} }

// ---------- strict JSON parser (restricted profile) ----------

type strictParser struct {
	s string
	i int
}

func parseStrictJSON(data []byte) (interface{}, error) {
	if len(data) >= 3 && data[0] == 0xEF && data[1] == 0xBB && data[2] == 0xBF {
		return nil, fail("BOM_REJECTED")
	}
	if !utf8Valid(data) {
		return nil, fail("INVALID_UTF8")
	}
	p := &strictParser{s: string(data)}
	v, err := p.parseValue(0)
	if err != nil {
		return nil, err
	}
	p.ws()
	if p.i != len(p.s) {
		return nil, fail("MALFORMED_JSON")
	}
	return v, nil
}

func utf8Valid(b []byte) bool {
	for i := 0; i < len(b); {
		c := b[i]
		if c < 0x80 {
			i++
			continue
		}
		if c < 0xC0 || c > 0xF7 {
			return false
		}
		if c < 0xE0 {
			i += 2
		} else if c < 0xF0 {
			i += 3
		} else {
			i += 4
		}
		if i > len(b) {
			return false
		}
	}
	return true
}

func (p *strictParser) ws() {
	for p.i < len(p.s) {
		switch p.s[p.i] {
		case ' ', '\t', '\n', '\r':
			p.i++
		default:
			return
		}
	}
}

func (p *strictParser) parseValue(depth int) (interface{}, error) {
	if depth > 100 {
		return nil, fail("TOO_DEEP")
	}
	p.ws()
	if p.i >= len(p.s) {
		return nil, fail("MALFORMED_JSON")
	}
	switch c := p.s[p.i]; {
	case c == '{':
		return p.parseObject(depth)
	case c == '[':
		return p.parseArray(depth)
	case c == '"':
		return p.parseString()
	case c == '-' || (c >= '0' && c <= '9'):
		return p.parseNumber()
	}
	if strings.HasPrefix(p.s[p.i:], "true") {
		p.i += 4
		return true, nil
	}
	if strings.HasPrefix(p.s[p.i:], "false") {
		p.i += 5
		return false, nil
	}
	if strings.HasPrefix(p.s[p.i:], "null") {
		p.i += 4
		return nil, nil
	}
	return nil, fail("MALFORMED_JSON")
}

func (p *strictParser) parseObject(depth int) (interface{}, error) {
	p.i++ // {
	obj := make(map[string]interface{})
	seen := make(map[string]bool)
	p.ws()
	if p.i < len(p.s) && p.s[p.i] == '}' {
		p.i++
		return obj, nil
	}
	for {
		p.ws()
		if p.i >= len(p.s) || p.s[p.i] != '"' {
			return nil, fail("MALFORMED_JSON")
		}
		key, err := p.parseString()
		if err != nil {
			return nil, err
		}
		if key == "__proto__" || key == "constructor" || key == "prototype" {
			return nil, fail("FORBIDDEN_KEY")
		}
		if seen[key] {
			return nil, fail("DUPLICATE_KEY")
		}
		seen[key] = true
		p.ws()
		if p.i >= len(p.s) || p.s[p.i] != ':' {
			return nil, fail("MALFORMED_JSON")
		}
		p.i++
		v, err := p.parseValue(depth + 1)
		if err != nil {
			return nil, err
		}
		obj[key] = v
		p.ws()
		if p.i >= len(p.s) {
			return nil, fail("MALFORMED_JSON")
		}
		switch p.s[p.i] {
		case ',':
			p.i++
		case '}':
			p.i++
			return obj, nil
		default:
			return nil, fail("MALFORMED_JSON")
		}
	}
}

func (p *strictParser) parseArray(depth int) (interface{}, error) {
	p.i++ // [
	arr := []interface{}{}
	p.ws()
	if p.i < len(p.s) && p.s[p.i] == ']' {
		p.i++
		return arr, nil
	}
	for {
		v, err := p.parseValue(depth + 1)
		if err != nil {
			return nil, err
		}
		arr = append(arr, v)
		p.ws()
		if p.i >= len(p.s) {
			return nil, fail("MALFORMED_JSON")
		}
		switch p.s[p.i] {
		case ',':
			p.i++
		case ']':
			p.i++
			return arr, nil
		default:
			return nil, fail("MALFORMED_JSON")
		}
	}
}

func (p *strictParser) parseString() (string, error) {
	p.i++ // opening quote
	var b []byte
	for {
		if p.i >= len(p.s) {
			return "", fail("MALFORMED_JSON")
		}
		c := p.s[p.i]
		if c == '"' {
			p.i++
			return string(b), nil
		}
		if c == '\\' {
			p.i++
			if p.i >= len(p.s) {
				return "", fail("MALFORMED_JSON")
			}
			e := p.s[p.i]
			p.i++
			switch e {
			case '"', '\\', '/':
				b = append(b, e)
			case 'b':
				b = append(b, '\b')
			case 'f':
				b = append(b, '\f')
			case 'n':
				b = append(b, '\n')
			case 'r':
				b = append(b, '\r')
			case 't':
				b = append(b, '\t')
			case 'u':
				if p.i+4 > len(p.s) {
					return "", fail("MALFORMED_JSON")
				}
				hex := p.s[p.i : p.i+4]
				for _, h := range hex {
					if !((h >= '0' && h <= '9') || (h >= 'a' && h <= 'f') || (h >= 'A' && h <= 'F')) {
						return "", fail("INVALID_UNICODE")
					}
				}
				p.i += 4
				code, err := parseHex4(hex)
				if err != nil {
					return "", err
				}
				if code >= 0xD800 && code <= 0xDBFF {
					if p.i+6 > len(p.s) || p.s[p.i] != '\\' || p.s[p.i+1] != 'u' {
						return "", fail("INVALID_UNICODE")
					}
					hex2 := p.s[p.i+2 : p.i+6]
					for _, h := range hex2 {
						if !((h >= '0' && h <= '9') || (h >= 'a' && h <= 'f') || (h >= 'A' && h <= 'F')) {
							return "", fail("INVALID_UNICODE")
						}
					}
					p.i += 6
					code2, err := parseHex4(hex2)
					if err != nil {
						return "", err
					}
					if code2 < 0xDC00 || code2 > 0xDFFF {
						return "", fail("INVALID_UNICODE")
					}
					b = append(b, []byte(string(rune(code)))...)
					b = append(b, []byte(string(rune(code2)))...)
				} else if code >= 0xDC00 && code <= 0xDFFF {
					return "", fail("INVALID_UNICODE")
				} else {
					b = append(b, []byte(string(rune(code)))...)
				}
			default:
				return "", fail("MALFORMED_JSON")
			}
			continue
		}
		if c < 0x20 {
			return "", fail("MALFORMED_JSON")
		}
		b = append(b, c)
		p.i++
	}
}

func parseHex4(s string) (int, error) {
	v := 0
	for _, h := range s {
		v = v*16 + int(h&0x0F)
	}
	return v, nil
}

func (p *strictParser) parseNumber() (interface{}, error) {
	start := p.i
	neg := false
	if p.s[p.i] == '-' {
		neg = true
		p.i++
	}
	if p.i >= len(p.s) || p.s[p.i] < '0' || p.s[p.i] > '9' {
		return nil, fail("MALFORMED_JSON")
	}
	if p.s[p.i] == '0' {
		p.i++
	} else {
		for p.i < len(p.s) && p.s[p.i] >= '0' && p.s[p.i] <= '9' {
			p.i++
		}
	}
	restricted := true
	if p.i < len(p.s) && p.s[p.i] == '.' {
		restricted = false
		p.i++
		if p.i >= len(p.s) || p.s[p.i] < '0' || p.s[p.i] > '9' {
			return nil, fail("MALFORMED_JSON")
		}
		for p.i < len(p.s) && p.s[p.i] >= '0' && p.s[p.i] <= '9' {
			p.i++
		}
	}
	if p.i < len(p.s) && (p.s[p.i] == 'e' || p.s[p.i] == 'E') {
		restricted = false
		p.i++
		if p.i < len(p.s) && (p.s[p.i] == '+' || p.s[p.i] == '-') {
			p.i++
		}
		if p.i >= len(p.s) || p.s[p.i] < '0' || p.s[p.i] > '9' {
			return nil, fail("MALFORMED_JSON")
		}
		for p.i < len(p.s) && p.s[p.i] >= '0' && p.s[p.i] <= '9' {
			p.i++
		}
	}
	token := p.s[start:p.i]
	if !restricted {
		return nil, fail("UNSUPPORTED_NUMBER")
	}
	if token == "-0" {
		return nil, fail("UNSUPPORTED_NUMBER")
	}
	var v int64
	digits := token
	if neg {
		digits = token[1:]
	}
	for _, c := range digits {
		v = v*10 + int64(c-'0')
		if v > 9007199254740991 {
			return nil, fail("UNSAFE_INTEGER")
		}
	}
	if neg {
		v = -v
	}
	return v, nil
}

// ---------- restricted canonicalizer (CG-VF-MA-JCS-PROFILE/1) ----------

func canonicalString(s string) (string, error) {
	var b strings.Builder
	b.WriteString(`"`)
	for _, r := range s {
		switch r {
		case '"':
			b.WriteString(`\"`)
		case '\\':
			b.WriteString(`\\`)
		case '\b':
			b.WriteString(`\b`)
		case '\f':
			b.WriteString(`\f`)
		case '\n':
			b.WriteString(`\n`)
		case '\r':
			b.WriteString(`\r`)
		case '\t':
			b.WriteString(`\t`)
		default:
			if r < 0x20 {
				fmt.Fprintf(&b, `\u%04x`, r)
			} else {
				b.WriteRune(r)
			}
		}
	}
	b.WriteString(`"`)
	return b.String(), nil
}

func canonicalize(v interface{}) (string, error) {
	switch x := v.(type) {
	case nil:
		return "null", nil
	case bool:
		if x {
			return "true", nil
		}
		return "false", nil
	case int64:
		return fmt.Sprintf("%d", x), nil
	case string:
		s, err := canonicalString(x)
		if err != nil {
			return "", err
		}
		return s, nil
	case []interface{}:
		parts := make([]string, len(x))
		for i, e := range x {
			c, err := canonicalize(e)
			if err != nil {
				return "", err
			}
			parts[i] = c
		}
		return "[" + strings.Join(parts, ",") + "]", nil
	case map[string]interface{}:
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		sort.Slice(keys, func(a, b int) bool { return utf16Less(keys[a], keys[b]) })
		parts := make([]string, len(keys))
		for i, k := range keys {
			ck, err := canonicalString(k)
			if err != nil {
				return "", err
			}
			cv, err := canonicalize(x[k])
			if err != nil {
				return "", err
			}
			parts[i] = ck + ":" + cv
		}
		return "{" + strings.Join(parts, ",") + "}", nil
	default:
		return "", fail("UNSUPPORTED_VALUE")
	}
}

func utf16Less(a, b string) bool {
	aa := utf16CodeUnits(a)
	bb := utf16CodeUnits(b)
	for i := 0; i < len(aa) && i < len(bb); i++ {
		if aa[i] != bb[i] {
			return aa[i] < bb[i]
		}
	}
	return len(aa) < len(bb)
}

func utf16CodeUnits(s string) []uint16 {
	out := make([]uint16, 0, len(s))
	for _, r := range s {
		if r <= 0xFFFF {
			out = append(out, uint16(r))
		} else {
			v := r - 0x10000
			out = append(out, uint16(0xD800+(v>>10)))
			out = append(out, uint16(0xDC00+(v&0x3FF)))
		}
	}
	return out
}

func digestObject(v interface{}) (string, error) {
	c, err := canonicalize(v)
	if err != nil {
		return "", err
	}
	sum := sha256Sum([]byte(c))
	return "sha256:" + hex.EncodeToString(sum[:]), nil
}

