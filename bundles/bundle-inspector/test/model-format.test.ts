import { describe, expect, it } from "vitest";
import {
  decodeBase64Bytes,
  decodeStrictUtf8Slice,
  detectPreviewKind,
  formatByteSize,
  formatHexDump,
  jsonUtf8ByteLength,
  parseBoundedJson,
  parseBoundedYaml,
} from "../src/shared/format.js";
import {
  InspectorToolError,
  joinRelativePath,
  normalizeRelativePath,
  toKernelPath,
} from "../src/shared/model.js";

describe("model path confinement", { tags: ["unit"] }, () => {
  it("normalizes empty, dot, and nested relative paths", () => {
    expect(normalizeRelativePath("")).toBe("");
    expect(normalizeRelativePath(".")).toBe("");
    expect(normalizeRelativePath("docs/readme.md")).toBe("docs/readme.md");
    expect(normalizeRelativePath("a/b/c/")).toBe("a/b/c");
    expect(toKernelPath("")).toBe("/");
    expect(toKernelPath("docs/readme.md")).toBe("/docs/readme.md");
    expect(joinRelativePath("", "a.txt")).toBe("a.txt");
    expect(joinRelativePath("dir", "a.txt")).toBe("dir/a.txt");
  });

  it("rejects absolute paths, traversal, dot segments, backslashes, and control characters", () => {
    for (const bad of [
      "/",
      "/docs/readme.md",
      "..",
      "a/../b",
      "a/./b",
      "a//b",
      "a\\b",
      "C:\\windows",
      "file:///etc/passwd",
      "a\u0000b",
      "a\nb",
      "a\u007fb",
    ]) {
      expect(() => normalizeRelativePath(bad)).toThrow(InspectorToolError);
    }
    expect(() => joinRelativePath("dir", "..")).toThrow(InspectorToolError);
  });
});

describe("format helpers", { tags: ["unit"] }, () => {
  it("measures JSON UTF-8 byte length and formats byte sizes", () => {
    expect(jsonUtf8ByteLength({ a: "你好" })).toBe(
      Buffer.byteLength('{"a":"你好"}', "utf8"),
    );
    expect(formatByteSize(null)).toBe("Unknown size");
    expect(formatByteSize(-1)).toBe("Unknown size");
    expect(formatByteSize(Number.NaN)).toBe("Unknown size");
    expect(formatByteSize("invalid")).toBe("invalid B");
    expect(formatByteSize(0)).toBe("0 B");
    expect(formatByteSize(512)).toBe("512 B");
    expect(formatByteSize(1536)).toBe("1.5 KiB");
    expect(formatByteSize(2 * 1024 * 1024)).toBe("2.0 MiB");
    expect(formatByteSize(3 * 1024 * 1024 * 1024)).toBe("3.0 GiB");
  });

  it("formats bounded hex dumps", () => {
    expect(formatHexDump(new Uint8Array(0))).toBe("(empty)");
    const dump = formatHexDump(new Uint8Array([0x48, 0x69, 0x00, 0xff]), 4);
    expect(dump).toContain("00000000  48 69 00 ff");
    expect(dump).toContain("|Hi..|");
  });

  it("decodes strict UTF-8 and trims trailing incomplete multi-byte sequences when hasMore", () => {
    expect(decodeStrictUtf8Slice(new Uint8Array(0), false)).toEqual({
      encoding: "utf-8",
      text: "",
      consumedBytes: 0,
    });
    expect(
      decodeStrictUtf8Slice(new Uint8Array([0x41, 0x00, 0x42]), false),
    ).toEqual({
      encoding: "binary",
      text: null,
      consumedBytes: 3,
    });
    expect(decodeStrictUtf8Slice(new Uint8Array([0xff, 0xfe]), false)).toEqual({
      encoding: "binary",
      text: null,
      consumedBytes: 2,
    });

    // "A你" -> 0x41, 0xe4, 0xbd, 0xa0; cut off last byte when hasMore=true
    const partial3 = new Uint8Array([0x41, 0xe4, 0xbd]);
    expect(decodeStrictUtf8Slice(partial3, true)).toEqual({
      encoding: "utf-8",
      text: "A",
      consumedBytes: 1,
    });
    expect(decodeStrictUtf8Slice(partial3, false)).toEqual({
      encoding: "binary",
      text: null,
      consumedBytes: 3,
    });

    // 4-byte emoji cut off after 1 byte
    const partial4 = new Uint8Array([0x41, 0xf0]);
    expect(decodeStrictUtf8Slice(partial4, true)).toEqual({
      encoding: "utf-8",
      text: "A",
      consumedBytes: 1,
    });

    // 2-byte char cut off after 1 byte
    const partial2 = new Uint8Array([0x41, 0xc3]);
    expect(decodeStrictUtf8Slice(partial2, true)).toEqual({
      encoding: "utf-8",
      text: "A",
      consumedBytes: 1,
    });
  });

  it("detects preview kinds by extension and encoding", () => {
    expect(detectPreviewKind("a.bin", "binary")).toBe("binary");
    expect(detectPreviewKind("a.json", "utf-8")).toBe("json");
    expect(detectPreviewKind(".bundle.yaml", "utf-8")).toBe("yaml");
    expect(detectPreviewKind("config.yml", "utf-8")).toBe("yaml");
    expect(detectPreviewKind("README.md", "utf-8")).toBe("text");
    expect(detectPreviewKind("index.html", "utf-8")).toBe("html");
    expect(detectPreviewKind("app.js", "utf-8")).toBe("html");
    expect(detectPreviewKind("notes.txt", "utf-8")).toBe("text");
    expect(detectPreviewKind("Makefile", "utf-8")).toBe("text");
  });

  it("parses bounded JSON and rejects invalid or oversized structures", () => {
    const ok = parseBoundedJson('{"a": [1, true, null, "hi"]}');
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.formatted).toContain('"a"');
    }

    const bad = parseBoundedJson("{bad");
    expect(bad.ok).toBe(false);

    const deep = parseBoundedJson("[[[[1]]]]", { maxDepth: 2 });
    expect(deep.ok).toBe(false);
    if (!deep.ok) {
      expect(deep.reason).toContain("depth");
    }

    const wide = parseBoundedJson("[1,2,3,4,5]", { maxNodes: 3 });
    expect(wide.ok).toBe(false);
    if (!wide.ok) {
      expect(wide.reason).toContain("node limit");
    }
  });

  it("parses bounded YAML with nested maps, sequences, scalars, and safety limits", () => {
    const yaml = [
      "# comment",
      "title: Hello World",
      "enabled: true",
      "disabled: false",
      "empty: null",
      "count: 42",
      "ratio: 3.14",
      "quoted: 'single'",
      'dquoted: "double"',
      "inlineArr: [1, two, true]",
      "inlineObj: {k: v, n: 2}",
      "nested:",
      "  child: value",
      "  list:",
      "    - first",
      "    - second",
      "    - nestedKey: nestedVal",
    ].join("\n");
    const res = parseBoundedYaml(yaml);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.formatted).toContain("title: Hello World");
      expect(res.formatted).toContain("enabled: true");
      expect(res.formatted).toContain("count: 42");
      expect(res.formatted).toContain("nested:");
      expect(res.nodeCount).toBeGreaterThan(5);
    }

    expect(parseBoundedYaml("").ok).toBe(true);
    expect(parseBoundedYaml("a: &anchor\n  b: *anchor").ok).toBe(true);
    expect(
      parseBoundedYaml("a: &anchor\n  b: *anchor", { maxAliases: 0 }).ok,
    ).toBe(false);
    expect(parseBoundedYaml("b: *missing").ok).toBe(false);
    expect(parseBoundedYaml("\ta: 1").ok).toBe(false);
    expect(
      parseBoundedYaml("a:\n  b:\n    c:\n      d: 1", { maxDepth: 2 }).ok,
    ).toBe(false);
    expect(parseBoundedYaml("a: 1\nb: 2\nc: 3\nd: 4", { maxNodes: 3 }).ok).toBe(
      false,
    );
  });

  it("enforces WI110 flow node/depth limits and rejects malformed YAML for plain-text fallback", () => {
    // 1001 elements in a single flow sequence must exceed default maxNodes (1000)
    const flow1001 = `[${Array.from({ length: 1001 }, (_, i) => String(i)).join(", ")}]`;
    const overNodes = parseBoundedYaml(flow1001);
    expect(overNodes.ok).toBe(false);
    if (!overNodes.ok) {
      expect(overNodes.reason).toContain("node limit");
    }

    // 33 nested flow arrays must exceed default maxDepth (32)
    const nested33 = "[".repeat(33) + "]".repeat(33);
    const overDepth = parseBoundedYaml(nested33);
    expect(overDepth.ok).toBe(false);
    if (!overDepth.ok) {
      expect(overDepth.reason).toContain("depth");
    }

    // Malformed syntax must fail rather than pass as valid YAML
    for (const malformed of [
      "a: [",
      "a: {",
      "a: [1, 2}",
      "a: [1,,2]",
      "a: [1",
      "a: [1:",
      'a: ["1" "2"]',
      "a: [ &",
      "a: [\n  &a",
      "a: [*",
      "a: {k",
      "a: {k:",
      "a: {k: 1",
      'a: {k: "1" b: 2}',
      "a: {,: 1}",
      "a: {k}",
      "a: {: v}",
      'a: "unterminated',
      "a: 'unterminated",
      "a: [1, 2] trailing",
      "a:\n  b: 1\n c: 2",
      "a:\n  b: 1\n    c: 2",
      "a:\n  b: 1\n  notamapping",
      "a: ]",
      ": emptykey",
      "a: &",
      "- a\n  b",
      "\ta: 1",
    ]) {
      const res = parseBoundedYaml(malformed);
      expect(res.ok, `expected malformed YAML to fail: ${malformed}`).toBe(
        false,
      );
    }

    // Valid multi-line flow, block scalars, quoted keys, directives, tags, and doc markers
    const validComplex = [
      "%YAML 1.2",
      "---",
      '"quoted\\"key" : !str "hello \\',
      '  world"',
      "'single''key' : 'it''s",
      "  fine'",
      "emptyVal: # comment",
      "nextKey:",
      "  - - nested",
      "  - # empty item",
      "  -",
      "    child: 1",
      "  - k: v",
      "  - [a: 1, b:, { 'q': 1, \"d\": 2, empty: }]",
      "multiFlow: [",
      "  1 # inline flow comment",
      "  ,",
      "  !tag &fAnchor 'two',",
      "  *fAnchor,",
      "]",
      "blockLit: |2- # chomp+indent",
      "  line 1 with *notAnAlias",
      "",
      "  line 2",
      "blockFold: >+",
      "  folded",
      "taggedBlock: !custom &bAnchor",
      "  val: *bAnchor",
      "plainWithHash: foo # bar",
      "...",
      "---",
      "secondDoc",
    ].join("\n");
    expect(parseBoundedYaml(validComplex).ok).toBe(true);
    expect(parseBoundedYaml('"just a quoted scalar"').ok).toBe(true);
    expect(parseBoundedYaml("'just a single quoted'").ok).toBe(true);
    expect(parseBoundedYaml("# only comment\n").ok).toBe(true);
    expect(parseBoundedYaml("a: [1, 2]").ok).toBe(true);
    expect(parseBoundedYaml("a: {x: 1, y: 2}").ok).toBe(true);
  });

  it("enforces WI112 limits and syntax on YAML document-start and document-end marker lines", () => {
    // Malformed inline payload on document-start line must fail closed for plain-text fallback
    expect(parseBoundedYaml("--- [").ok).toBe(false);
    expect(parseBoundedYaml("---\t[").ok).toBe(false);

    // 33 nested flow arrays after `--- ` must exceed default maxDepth (32)
    const nested33 = `--- ${"[".repeat(33)}${"]".repeat(33)}`;
    const overDepth = parseBoundedYaml(nested33);
    expect(overDepth.ok).toBe(false);
    if (!overDepth.ok) {
      expect(overDepth.reason).toContain("depth");
    }

    // 1001 flow entries after `--- ` must exceed default maxNodes (1000)
    const flow1001 = `--- [${Array.from({ length: 1001 }, (_, i) => String(i)).join(", ")}]`;
    const overNodes = parseBoundedYaml(flow1001);
    expect(overNodes.ok).toBe(false);
    if (!overNodes.ok) {
      expect(overNodes.reason).toContain("node limit");
    }

    // Valid inline payloads on `---` are parsed and counted under the same limits
    const inlineSeq = parseBoundedYaml("--- [1, 2, 3]");
    expect(inlineSeq.ok).toBe(true);
    if (inlineSeq.ok) {
      expect(inlineSeq.nodeCount).toBe(4);
      expect(inlineSeq.maxDepth).toBe(2);
    }

    const inlineMap = parseBoundedYaml("--- {a: 1}");
    expect(inlineMap.ok).toBe(true);
    if (inlineMap.ok) {
      expect(inlineMap.nodeCount).toBe(2);
      expect(inlineMap.maxDepth).toBe(2);
    }

    // Comments after markers and block scalars followed by another document marker
    expect(parseBoundedYaml("--- # comment\na: 1\n... # end").ok).toBe(true);
    const blockDoc = parseBoundedYaml("--- |\n  hello\n---\nsecond");
    expect(blockDoc.ok).toBe(true);
    if (blockDoc.ok) {
      expect(blockDoc.nodeCount).toBe(2);
      expect(blockDoc.maxDepth).toBe(1);
    }

    // Trailing content after inline document or after `...` fails closed
    expect(parseBoundedYaml("--- [1, 2]\nextra: 3").ok).toBe(false);
    expect(parseBoundedYaml("... trailing").ok).toBe(false);
  });

  it("decodes base64 bytes accurately", () => {
    expect(decodeBase64Bytes("")).toEqual(new Uint8Array(0));
    expect(
      decodeBase64Bytes(Buffer.from([0x41, 0x00, 0xff]).toString("base64")),
    ).toEqual(new Uint8Array([0x41, 0x00, 0xff]));
  });
});
