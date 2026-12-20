/**
 * RFC 8785 JSON Canonicalization Scheme (JCS) in zero-dependency ESM JavaScript.
 *
 * Exports:
 * - CanonicalizationError
 * - formatNumber(value)
 * - formatString(value)
 * - canonicalize(value, options)
 * - canonicalizeBytes(value, options)
 * - canonicalizeJsonText(rawJson, options)
 */

const DEFAULT_MAX_NESTING_DEPTH = 128;
const DEFAULT_MAX_INPUT_BYTES = 67108864;
const CONTROL_CHAR_LIMIT = 0x20;
const HIGH_SURROGATE_START = 0xd800;
const HIGH_SURROGATE_END = 0xdbff;
const LOW_SURROGATE_START = 0xdc00;
const LOW_SURROGATE_END = 0xdfff;
const HEX_PAD_WIDTH = 4;
const HEX_RADIX = 16;

const CHAR_ESCAPE_MAP = new Map([
  ["\b", "\\b"],
  ["\f", "\\f"],
  ["\n", "\\n"],
  ["\r", "\\r"],
  ["\t", "\\t"],
  ["\"", "\\\""],
  ["\\", "\\\\"],
]);

const JSON_NUMBER_PATTERN = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

export class CanonicalizationError extends Error {
  constructor(message) {
    super(message);
    this.name = "CanonicalizationError";
  }
}

export function formatNumber(value) {
  if (typeof value !== "number") {
    throw new CanonicalizationError(`Expected number, got ${typeof value}`);
  }
  if (!Number.isFinite(value)) {
    throw new CanonicalizationError(`Non-finite number not allowed: ${String(value)}`);
  }
  if (Object.is(value, -0) || value === 0) {
    return "0";
  }
  return String(value);
}

export function formatString(value) {
  if (typeof value !== "string") {
    throw new CanonicalizationError(`Expected string, got ${typeof value}`);
  }
  let out = "\"";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= HIGH_SURROGATE_START && code <= HIGH_SURROGATE_END) {
      if (i + 1 >= value.length) {
        throw new CanonicalizationError(
          `Unpaired high surrogate U+${code.toString(HEX_RADIX).toUpperCase()}`
        );
      }
      const next = value.charCodeAt(i + 1);
      if (next < LOW_SURROGATE_START || next > LOW_SURROGATE_END) {
        throw new CanonicalizationError(
          `Unpaired high surrogate U+${code.toString(HEX_RADIX).toUpperCase()}`
        );
      }
      out += value[i] + value[i + 1];
      i += 1;
      continue;
    }
    if (code >= LOW_SURROGATE_START && code <= LOW_SURROGATE_END) {
      throw new CanonicalizationError(
        `Unpaired low surrogate U+${code.toString(HEX_RADIX).toUpperCase()}`
      );
    }
    const ch = value[i];
    const mapped = CHAR_ESCAPE_MAP.get(ch);
    if (mapped !== undefined) {
      out += mapped;
    } else if (code < CONTROL_CHAR_LIMIT) {
      out += `\\u${code.toString(HEX_RADIX).padStart(HEX_PAD_WIDTH, "0")}`;
    } else {
      out += ch;
    }
  }
  out += "\"";
  return out;
}

function compareUtf16CodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function encodeValue(value, depth, maxDepth) {
  if (depth > maxDepth) {
    throw new CanonicalizationError(
      `Value nesting depth exceeds maxNestingDepth=${maxDepth}`
    );
  }
  if (value === null) {
    return "null";
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "number") {
    return formatNumber(value);
  }
  if (typeof value === "string") {
    return formatString(value);
  }
  if (Array.isArray(value)) {
    const parts = new Array(value.length);
    for (let i = 0; i < value.length; i += 1) {
      parts[i] = encodeValue(value[i], depth + 1, maxDepth);
    }
    return `[${parts.join(",")}]`;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort(compareUtf16CodeUnits);
    const members = new Array(keys.length);
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      members[i] = `${formatString(key)}:${encodeValue(value[key], depth + 1, maxDepth)}`;
    }
    return `{${members.join(",")}}`;
  }
  throw new CanonicalizationError(`Unsupported JSON value type: ${typeof value}`);
}

export function canonicalize(value, options = {}) {
  const maxDepth =
    options.maxNestingDepth === undefined
      ? DEFAULT_MAX_NESTING_DEPTH
      : options.maxNestingDepth;
  return encodeValue(value, 0, maxDepth);
}

export function canonicalizeBytes(value, options = {}) {
  const maxBytes =
    options.maxInputBytes === undefined
      ? DEFAULT_MAX_INPUT_BYTES
      : options.maxInputBytes;
  const encoded = UTF8_ENCODER.encode(canonicalize(value, options));
  if (encoded.byteLength > maxBytes) {
    throw new CanonicalizationError(
      `Canonical JSON output (${encoded.byteLength} bytes) exceeds maxInputBytes=${maxBytes}`
    );
  }
  return encoded;
}

function parseStrictJson(text, { rejectDuplicateKeys, maxNestingDepth }) {
  let pos = 0;
  const len = text.length;

  function skipWs() {
    while (pos < len) {
      const ch = text.charCodeAt(pos);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        pos += 1;
      } else {
        break;
      }
    }
  }

  function parseStringToken() {
    if (text[pos] !== "\"") {
      throw new CanonicalizationError(`Expected string at offset ${pos}`);
    }
    const start = pos;
    pos += 1;
    while (pos < len) {
      const code = text.charCodeAt(pos);
      if (code < CONTROL_CHAR_LIMIT) {
        throw new CanonicalizationError(`Unescaped control character at offset ${pos}`);
      }
      if (code === 0x5c) {
        pos += 1;
        if (pos >= len) {
          throw new CanonicalizationError("Unterminated escape sequence");
        }
        const esc = text[pos];
        if (esc === "u") {
          const hex = text.slice(pos + 1, pos + 1 + HEX_PAD_WIDTH);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            throw new CanonicalizationError(`Invalid unicode escape at offset ${pos}`);
          }
          pos += 1 + HEX_PAD_WIDTH;
        } else if (
          esc === "\"" ||
          esc === "\\" ||
          esc === "/" ||
          esc === "b" ||
          esc === "f" ||
          esc === "n" ||
          esc === "r" ||
          esc === "t"
        ) {
          pos += 1;
        } else {
          throw new CanonicalizationError(`Invalid escape '\\${esc}' at offset ${pos}`);
        }
      } else if (code === 0x22) {
        pos += 1;
        const slice = text.slice(start, pos);
        try {
          return JSON.parse(slice);
        } catch (err) {
          throw new CanonicalizationError(`Malformed string literal: ${err.message}`);
        }
      } else {
        pos += 1;
      }
    }
    throw new CanonicalizationError("Unterminated string literal");
  }

  function parseNumberToken() {
    JSON_NUMBER_PATTERN.lastIndex = pos;
    const match = JSON_NUMBER_PATTERN.exec(text);
    if (match === null) {
      throw new CanonicalizationError(`Invalid JSON token at offset ${pos}`);
    }
    const token = match[0];
    pos += token.length;
    const parsed = JSON.parse(token);
    if (!Number.isFinite(parsed)) {
      throw new CanonicalizationError(`Non-finite number not allowed: ${token}`);
    }
    return parsed;
  }

  function parseValue(depth) {
    if (depth > maxNestingDepth) {
      throw new CanonicalizationError(
        `Input nesting depth exceeds maxNestingDepth=${maxNestingDepth}`
      );
    }
    skipWs();
    if (pos >= len) {
      throw new CanonicalizationError("Unexpected end of JSON input");
    }
    const ch = text[pos];
    if (ch === "\"") {
      return parseStringToken();
    }
    if (ch === "{") {
      pos += 1;
      skipWs();
      const obj = Object.create(null);
      const seen = new Set();
      if (text[pos] === "}") {
        pos += 1;
        return obj;
      }
      while (true) {
        skipWs();
        if (text[pos] !== "\"") {
          throw new CanonicalizationError(`Expected object key at offset ${pos}`);
        }
        const key = parseStringToken();
        if (rejectDuplicateKeys && seen.has(key)) {
          throw new CanonicalizationError(`Duplicate object key rejected: ${JSON.stringify(key)}`);
        }
        seen.add(key);
        skipWs();
        if (text[pos] !== ":") {
          throw new CanonicalizationError(`Expected ':' after key at offset ${pos}`);
        }
        pos += 1;
        const val = parseValue(depth + 1);
        Object.defineProperty(obj, key, {
          value: val,
          enumerable: true,
          writable: true,
          configurable: true,
        });
        skipWs();
        if (text[pos] === "}") {
          pos += 1;
          return obj;
        }
        if (text[pos] !== ",") {
          throw new CanonicalizationError(`Expected ',' or '}' at offset ${pos}`);
        }
        pos += 1;
      }
    }
    if (ch === "[") {
      pos += 1;
      skipWs();
      const arr = [];
      if (text[pos] === "]") {
        pos += 1;
        return arr;
      }
      while (true) {
        arr.push(parseValue(depth + 1));
        skipWs();
        if (text[pos] === "]") {
          pos += 1;
          return arr;
        }
        if (text[pos] !== ",") {
          throw new CanonicalizationError(`Expected ',' or ']' at offset ${pos}`);
        }
        pos += 1;
      }
    }
    if (text.startsWith("true", pos)) {
      pos += 4;
      return true;
    }
    if (text.startsWith("false", pos)) {
      pos += 5;
      return false;
    }
    if (text.startsWith("null", pos)) {
      pos += 4;
      return null;
    }
    return parseNumberToken();
  }

  const result = parseValue(0);
  skipWs();
  if (pos !== len) {
    throw new CanonicalizationError(`Trailing content at offset ${pos}`);
  }
  return result;
}

export function canonicalizeJsonText(rawJson, options = {}) {
  const maxBytes =
    options.maxInputBytes === undefined
      ? DEFAULT_MAX_INPUT_BYTES
      : options.maxInputBytes;
  const maxNestingDepth =
    options.maxNestingDepth === undefined
      ? DEFAULT_MAX_NESTING_DEPTH
      : options.maxNestingDepth;
  const rejectDuplicateKeys =
    options.rejectDuplicateKeys === undefined
      ? true
      : Boolean(options.rejectDuplicateKeys);

  let text;
  if (rawJson instanceof Uint8Array) {
    if (rawJson.byteLength > maxBytes) {
      throw new CanonicalizationError(
        `Input (${rawJson.byteLength} bytes) exceeds maxInputBytes=${maxBytes}`
      );
    }
    try {
      text = UTF8_DECODER.decode(rawJson);
    } catch (err) {
      throw new CanonicalizationError(`Invalid UTF-8 JSON input: ${err.message}`);
    }
  } else if (typeof rawJson === "string") {
    const byteLength = UTF8_ENCODER.encode(rawJson).byteLength;
    if (byteLength > maxBytes) {
      throw new CanonicalizationError(
        `Input (${byteLength} bytes) exceeds maxInputBytes=${maxBytes}`
      );
    }
    text = rawJson;
  } else {
    throw new CanonicalizationError(`Expected string or Uint8Array, got ${typeof rawJson}`);
  }

  const parsed = parseStrictJson(text, { rejectDuplicateKeys, maxNestingDepth });
  return canonicalize(parsed, { maxNestingDepth, maxInputBytes: maxBytes });
}
