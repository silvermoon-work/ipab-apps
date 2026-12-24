import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export const SYSTEM_APP_MANIFEST_PATH = "resources/system-app.json";
export const SYSTEM_APP_MANIFEST_FORMAT = 1;
export const SYSTEM_APP_MANIFEST_MAX_BYTES = 32 * 1024;

const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function decodeBase32Lower(str) {
  if (str.length === 0) return null;
  let bits = 0;
  let value = 0;
  const out = [];
  for (let i = 0; i < str.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(str[i]);
    if (idx < 0) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  if (bits > 0 && (value & ((1 << bits) - 1)) !== 0) return null;
  return new Uint8Array(out);
}

function decodeBase58Btc(str) {
  if (str.length === 0) return null;
  const bytes = [0];
  for (let i = 0; i < str.length; i += 1) {
    const carryInit = BASE58_ALPHABET.indexOf(str[i]);
    if (carryInit < 0) return null;
    let carry = carryInit;
    for (let j = 0; j < bytes.length; j += 1) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  for (let i = 0; i < str.length && str[i] === "1"; i += 1) {
    bytes.push(0);
  }
  bytes.reverse();
  return new Uint8Array(bytes);
}

function readVarint(bytes, offset) {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < bytes.length && shift < 49) {
    const b = bytes[pos];
    pos += 1;
    result += (b & 0x7f) * 2 ** shift;
    if ((b & 0x80) === 0) {
      return { value: result, nextOffset: pos };
    }
    shift += 7;
  }
  return null;
}

const APP_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const EXACT_SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;
const COMPARATOR_RE =
  /^(?:>=|<=|>|<|=|\^|~)?(?:0|[1-9]\d*|x|X|\*)(?:\.(?:0|[1-9]\d*|x|X|\*)(?:\.(?:0|[1-9]\d*|x|X|\*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?)?)?$/;

const ALLOWED_ROOT_KEYS = new Set([
  "format",
  "name",
  "version",
  "kernelAbi",
  "minKernelVersion",
  "l1ApiVersion",
  "bindings",
]);

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export function isValidExactSemVer(value) {
  return (
    typeof value === "string" &&
    value.length <= 128 &&
    EXACT_SEMVER_RE.test(value)
  );
}

export function isValidSemVerRange(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 128) return false;
  const clauses = trimmed.split("||");
  for (const clause of clauses) {
    const tokens = clause.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return false;
    for (const token of tokens) {
      if (!COMPARATOR_RE.test(token)) return false;
    }
  }
  return true;
}

export function isValidCidString(value) {
  if (typeof value !== "string" || value.length < 10 || value.length > 256) {
    return false;
  }
  // CIDv0 (base58btc SHA2-256 32-byte digest)
  if (value.startsWith("Qm") && value.length === 46) {
    const raw = decodeBase58Btc(value);
    return (
      raw !== null && raw.length === 34 && raw[0] === 0x12 && raw[1] === 0x20
    );
  }
  // CIDv1 (multibase 'b' base32lower or 'z' base58btc)
  let raw;
  if (value[0] === "b") {
    raw = decodeBase32Lower(value.slice(1));
  } else if (value[0] === "z") {
    raw = decodeBase58Btc(value.slice(1));
  } else {
    return false;
  }
  if (!raw || raw.length < 4) return false;
  const version = readVarint(raw, 0);
  if (!version || version.value !== 1) return false;
  const codec = readVarint(raw, version.nextOffset);
  if (!codec || codec.value <= 0) return false;
  const hashCode = readVarint(raw, codec.nextOffset);
  if (!hashCode || hashCode.value <= 0) return false;
  const digestLen = readVarint(raw, hashCode.nextOffset);
  if (!digestLen || digestLen.value <= 0) return false;
  return digestLen.nextOffset + digestLen.value === raw.length;
}

/**
 * Scan raw JSON text and reject any object containing duplicate keys at any nesting level.
 * Runs before or alongside JSON.parse, which silently keeps the last duplicate key.
 */
export function assertNoDuplicateJsonKeys(text) {
  let i = 0;
  const n = text.length;

  const skipWs = () => {
    while (i < n) {
      const ch = text.charCodeAt(i);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        i += 1;
      } else {
        break;
      }
    }
  };

  const readString = () => {
    if (text[i] !== '"') {
      throw new Error(`Invalid JSON: expected '"' at offset ${String(i)}`);
    }
    const start = i;
    i += 1;
    while (i < n) {
      const ch = text[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"') {
        i += 1;
        return JSON.parse(text.slice(start, i));
      }
      i += 1;
    }
    throw new Error("Invalid JSON: unterminated string literal");
  };

  const readValue = () => {
    skipWs();
    if (i >= n) {
      throw new Error("Invalid JSON: unexpected end of input");
    }
    const ch = text[i];
    if (ch === "{") {
      i += 1;
      const seen = new Set();
      skipWs();
      if (text[i] === "}") {
        i += 1;
        return;
      }
      while (i < n) {
        skipWs();
        const key = readString();
        if (seen.has(key)) {
          throw new Error(`Duplicate JSON key: "${key}"`);
        }
        seen.add(key);
        skipWs();
        if (text[i] !== ":") {
          throw new Error(`Invalid JSON: expected ':' at offset ${String(i)}`);
        }
        i += 1;
        readValue();
        skipWs();
        if (text[i] === ",") {
          i += 1;
          continue;
        }
        if (text[i] === "}") {
          i += 1;
          return;
        }
        throw new Error(
          `Invalid JSON: expected ',' or '}' at offset ${String(i)}`,
        );
      }
      throw new Error("Invalid JSON: unterminated object");
    }
    if (ch === "[") {
      i += 1;
      skipWs();
      if (text[i] === "]") {
        i += 1;
        return;
      }
      while (i < n) {
        readValue();
        skipWs();
        if (text[i] === ",") {
          i += 1;
          continue;
        }
        if (text[i] === "]") {
          i += 1;
          return;
        }
        throw new Error(
          `Invalid JSON: expected ',' or ']' at offset ${String(i)}`,
        );
      }
      throw new Error("Invalid JSON: unterminated array");
    }
    if (ch === '"') {
      readString();
      return;
    }
    // Primitive (number, true, false, null): consume until delimiter
    const start = i;
    while (i < n && !/[\s,}\]]/.test(text[i])) {
      i += 1;
    }
    if (i === start) {
      throw new Error(`Invalid JSON: unexpected token at offset ${String(i)}`);
    }
  };

  readValue();
  skipWs();
  if (i !== n) {
    throw new Error(
      `Invalid JSON: unexpected trailing characters at offset ${String(i)}`,
    );
  }
}

export function validateSystemAppManifest(raw) {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("system-app.json must be a JSON object");
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_ROOT_KEYS.has(key)) {
      throw new Error(`Unknown system-app.json field: "${key}"`);
    }
  }
  if (raw.format !== SYSTEM_APP_MANIFEST_FORMAT) {
    throw new Error(
      `Unsupported system-app.json format: expected ${String(SYSTEM_APP_MANIFEST_FORMAT)}, got ${String(raw.format)}`,
    );
  }
  if (typeof raw.name !== "string" || !APP_NAME_RE.test(raw.name)) {
    throw new Error(`Invalid system-app.json name: ${String(raw.name)}`);
  }
  if (!isValidExactSemVer(raw.version)) {
    throw new Error(
      `Invalid system-app.json version (must be exact SemVer): ${String(raw.version)}`,
    );
  }
  if (!isValidSemVerRange(raw.kernelAbi)) {
    throw new Error(
      `Invalid system-app.json kernelAbi (must be non-empty SemVer range): ${String(raw.kernelAbi)}`,
    );
  }
  if (
    raw.minKernelVersion !== undefined &&
    !isValidExactSemVer(raw.minKernelVersion)
  ) {
    throw new Error(
      `Invalid system-app.json minKernelVersion (must be exact SemVer): ${String(raw.minKernelVersion)}`,
    );
  }
  if (raw.l1ApiVersion !== undefined && !isValidSemVerRange(raw.l1ApiVersion)) {
    throw new Error(
      `Invalid system-app.json l1ApiVersion (must be non-empty SemVer range): ${String(raw.l1ApiVersion)}`,
    );
  }
  if (!Array.isArray(raw.bindings)) {
    throw new Error("system-app.json bindings must be an array");
  }

  let hasFallback = false;
  const seenSchemas = new Set();
  const normalizedBindings = [];

  for (let index = 0; index < raw.bindings.length; index += 1) {
    const entry = raw.bindings[index];
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new Error(
        `system-app.json bindings[${String(index)}] must be an object`,
      );
    }
    const keys = Object.keys(entry);
    if (entry.kind === "fallback") {
      if (keys.length !== 1) {
        throw new Error(
          `system-app.json bindings[${String(index)}] fallback entry must not have extra fields`,
        );
      }
      if (hasFallback) {
        throw new Error("system-app.json bindings contains duplicate fallback");
      }
      hasFallback = true;
      normalizedBindings.push({ kind: "fallback" });
    } else if (entry.kind === "schema") {
      if (keys.length !== 2 || !Object.hasOwn(entry, "schemaCid")) {
        throw new Error(
          `system-app.json bindings[${String(index)}] schema entry must have exactly kind and schemaCid`,
        );
      }
      if (!isValidCidString(entry.schemaCid)) {
        throw new Error(
          `Invalid system-app.json bindings[${String(index)}].schemaCid: ${String(entry.schemaCid)}`,
        );
      }
      if (seenSchemas.has(entry.schemaCid)) {
        throw new Error(
          `system-app.json bindings contains duplicate schemaCid: ${entry.schemaCid}`,
        );
      }
      seenSchemas.add(entry.schemaCid);
      normalizedBindings.push({ kind: "schema", schemaCid: entry.schemaCid });
    } else {
      throw new Error(
        `Unknown system-app.json bindings[${String(index)}].kind: ${String(entry.kind)}`,
      );
    }
  }

  return {
    format: SYSTEM_APP_MANIFEST_FORMAT,
    name: raw.name,
    version: raw.version,
    kernelAbi: raw.kernelAbi.trim(),
    ...(raw.minKernelVersion !== undefined
      ? { minKernelVersion: raw.minKernelVersion }
      : {}),
    ...(raw.l1ApiVersion !== undefined
      ? { l1ApiVersion: raw.l1ApiVersion.trim() }
      : {}),
    bindings: normalizedBindings,
  };
}

export function parseSystemAppManifestJson(input) {
  const bytes =
    typeof input === "string"
      ? new TextEncoder().encode(input)
      : input instanceof Uint8Array
        ? input
        : null;
  if (!bytes) {
    throw new Error(
      "system-app.json input must be a UTF-8 string or Uint8Array",
    );
  }
  if (bytes.byteLength > SYSTEM_APP_MANIFEST_MAX_BYTES) {
    throw new Error(
      `system-app.json exceeds maximum size of ${String(SYSTEM_APP_MANIFEST_MAX_BYTES)} bytes (got ${String(bytes.byteLength)})`,
    );
  }
  let text;
  try {
    text = utf8Decoder.decode(bytes);
  } catch (cause) {
    throw new Error("system-app.json must be valid UTF-8", { cause });
  }
  assertNoDuplicateJsonKeys(text);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    throw new Error("system-app.json is not valid JSON", { cause });
  }
  return validateSystemAppManifest(parsed);
}

export async function writeSystemAppManifest(stageDir, manifest) {
  const validated = validateSystemAppManifest(manifest);
  const text = `${JSON.stringify(validated, null, 2)}\n`;
  parseSystemAppManifestJson(text);
  const outPath = join(stageDir, SYSTEM_APP_MANIFEST_PATH);
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, text, "utf8");
  return validated;
}
