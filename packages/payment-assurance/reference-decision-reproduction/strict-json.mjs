// Strict JSON parser for security-sensitive bundle verification.
// Goals: reject duplicate keys, trailing data, invalid UTF-8, unsafe numbers, excessive depth/size.
// Not RFC 8785 JCS; this is a pre-parse safety gate.

export function parseStrictJson(text, { maxBytes = 2 * 1024 * 1024, maxDepth = 64 } = {}) {
  if (typeof text !== 'string') return { ok:false, reason:'UNSUPPORTED_SCHEMA', detail:'input must be UTF-8 JSON string' };
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > maxBytes) return { ok:false, reason:'UNSUPPORTED_SCHEMA', detail:'MAX_SIZE_EXCEEDED' };
  // Reject control chars that are not allowed whitespace in JSON
  for (let i=0;i<text.length;i++) {
    const c = text.charCodeAt(i);
    if (c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) return { ok:false, reason:'UNSUPPORTED_SCHEMA', detail:'INVALID_CONTROL_CHAR' };
  }
  const tokens = [];
  let i = 0;
  function skipWs(){ while(i<text.length){ const c=text[i]; if(c===' '||c==='\n'||c==='\r'||c==='\t') i++; else break; } }
  function parseValue(depth){
    if (depth > maxDepth) throw new Error('MAX_DEPTH_EXCEEDED');
    skipWs();
    if (i>=text.length) throw new Error('UNEXPECTED_EOF');
    const ch = text[i];
    if (ch === '{') return parseObject(depth+1);
    if (ch === '[') return parseArray(depth+1);
    if (ch === '"') return parseString();
    if (ch === 't') return parseLiteral('true', true);
    if (ch === 'f') return parseLiteral('false', false);
    if (ch === 'n') return parseLiteral('null', null);
    if (ch === '-' || (ch>='0' && ch<='9')) return parseNumber();
    throw new Error('UNEXPECTED_TOKEN');
  }
  function parseLiteral(lit, val){ if(text.slice(i,i+lit.length)!==lit) throw new Error('INVALID_LITERAL'); i+=lit.length; return val; }
  function parseString(){
    if(text[i] !== '"') throw new Error('EXPECTED_STRING');
    i++; let out='';
    while(i<text.length){
      const ch=text[i++];
      if(ch==='"') return out;
      if(ch==='\\'){
        if(i>=text.length) throw new Error('BAD_ESCAPE');
        const e=text[i++];
        if(e==='"'||e==='\\'||e==='/') out+=e;
        else if(e==='b') out+='\b';
        else if(e==='f') out+='\f';
        else if(e==='n') out+='\n';
        else if(e==='r') out+='\r';
        else if(e==='t') out+='\t';
        else if(e==='u'){
          const hex=text.slice(i,i+4); if(!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Error('BAD_UNICODE_ESCAPE');
          const code=parseInt(hex,16);
          // reject lone surrogates
          if(code>=0xD800 && code<=0xDBFF){
            // must be followed by \uXXXX surrogate pair
            const next=text.slice(i+4,i+10);
            if(!/^\\u[0-9a-fA-F]{4}$/.test(next)) throw new Error('LONE_SURROGATE');
            const low=parseInt(next.slice(2),16);
            if(low<0xDC00 || low>0xDFFF) throw new Error('LONE_SURROGATE');
            out+=String.fromCharCode(code)+String.fromCharCode(low);
            i+=10; continue;
          }
          if(code>=0xDC00 && code<=0xDFFF) throw new Error('LONE_SURROGATE');
          out+=String.fromCharCode(code); i+=4;
        } else throw new Error('BAD_ESCAPE');
      } else {
        const code=ch.charCodeAt(0);
        if(code < 0x20) throw new Error('INVALID_CONTROL_CHAR');
        out+=ch;
      }
    }
    throw new Error('UNTERMINATED_STRING');
  }
  function parseNumber(){
    const start=i;
    if(text[i]==='-') i++;
    if(i>=text.length) throw new Error('BAD_NUMBER');
    if(text[i]==='0'){ i++; if(i<text.length && /[0-9]/.test(text[i])) throw new Error('LEADING_ZERO'); }
    else if(text[i]>='1' && text[i]<='9'){ while(i<text.length && /[0-9]/.test(text[i])) i++; }
    else throw new Error('BAD_NUMBER');
    if(i<text.length && text[i]==='.') {
      i++; if(i>=text.length || !/[0-9]/.test(text[i])) throw new Error('BAD_NUMBER');
      while(i<text.length && /[0-9]/.test(text[i])) i++;
    }
    if(i<text.length && (text[i]==='e' || text[i]==='E')){
      // reject exponent notation for security-canonical numeric fields; safer to reject generally
      throw new Error('EXPONENT_NOT_ALLOWED');
    }
    const raw=text.slice(start,i);
    const n=Number(raw);
    if(!Number.isFinite(n)) throw new Error('NON_FINITE_NUMBER');
    if(Object.is(n,-0)) throw new Error('NEGATIVE_ZERO');
    if(!Number.isInteger(n)) {
      // allow decimals but keep as number; canonicalization risk documented
      return n;
    }
    if(!Number.isSafeInteger(n)) throw new Error('UNSAFE_INTEGER');
    return n;
  }
  function parseObject(depth){
    i++; // {
    const obj={};
    const seen=new Set();
    skipWs();
    if(i<text.length && text[i]==='}'){ i++; return obj; }
    while(true){
      skipWs();
      if(i>=text.length || text[i] !== '"') throw new Error('EXPECTED_KEY');
      const key=parseString();
      if(seen.has(key)) throw new Error('DUPLICATE_KEY');
      seen.add(key);
      skipWs();
      if(text[i] !== ':') throw new Error('EXPECTED_COLON');
      i++;
      const val=parseValue(depth);
      obj[key]=val;
      skipWs();
      if(text[i] === ','){ i++; skipWs(); if(text[i] === '}') throw new Error('TRAILING_COMMA'); continue; }
      if(text[i] === '}'){ i++; return obj; }
      throw new Error('EXPECTED_COMMA_OR_BRACE');
    }
  }
  function parseArray(depth){
    i++; // [
    const arr=[];
    skipWs();
    if(i<text.length && text[i]===']'){ i++; return arr; }
    while(true){
      const val=parseValue(depth);
      arr.push(val);
      skipWs();
      if(text[i] === ','){ i++; skipWs(); if(text[i] === ']') throw new Error('TRAILING_COMMA'); continue; }
      if(text[i] === ']'){ i++; return arr; }
      throw new Error('EXPECTED_COMMA_OR_BRACKET');
    }
  }
  try {
    const value = parseValue(0);
    skipWs();
    if (i !== text.length) return { ok:false, reason:'UNSUPPORTED_SCHEMA', detail:'TRAILING_DATA' };
    return { ok:true, value };
  } catch (e) {
    return { ok:false, reason:'UNSUPPORTED_SCHEMA', detail: String(e.message||e) };
  }
}
