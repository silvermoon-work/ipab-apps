import { openBundle } from "@ipab/bundle";
import { CarReader } from "@ipld/car";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  parseSystemAppManifestJson,
  SYSTEM_APP_MANIFEST_MAX_BYTES,
  SYSTEM_APP_MANIFEST_PATH,
} from "./system-app-manifest.mjs";

export const MISSING_SYSTEM_APP_MANIFEST_CODE = "MISSING_SYSTEM_APP_MANIFEST";

async function readStreamBytes(stream, maxBytes, label) {
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.byteLength;
    if (total > maxBytes) {
      throw new Error(
        `${label} exceeds maximum size of ${String(maxBytes)} bytes`,
      );
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Verify a final release CAR directly from its archived bytes:
 * - exactly one CAR root (matching expectedCid when supplied)
 * - valid Content Bundle with a readable manifest.entry
 * - valid resources/system-app.json matching expectedName and expectedVersion
 */
export async function verifyReleaseCar({
  carPath,
  carBytes: suppliedBytes,
  expectedCid,
  expectedName,
  expectedVersion,
  expectedEntry,
}) {
  const carBytes =
    suppliedBytes !== undefined
      ? Buffer.from(suppliedBytes)
      : await readFile(carPath);
  const sha256 = createHash("sha256").update(carBytes).digest("hex");
  const reader = await CarReader.fromBytes(carBytes);
  const roots = await reader.getRoots();
  if (roots.length !== 1) {
    throw new Error(
      `Release CAR must have exactly 1 root, found ${String(roots.length)}`,
    );
  }
  const root = roots[0];
  const cid = root.toString();
  if (expectedCid !== undefined && cid !== expectedCid) {
    throw new Error(
      `Release CAR root CID mismatch: expected ${expectedCid}, got ${cid}`,
    );
  }

  const bundle = await openBundle(root, {
    async resolveCid(blockCid) {
      const block = await reader.get(blockCid);
      if (!block) {
        throw new Error(`Release CAR missing block ${blockCid.toString()}`);
      }
      return block.bytes;
    },
  });
  const entry = bundle.manifest.entry;
  if (typeof entry !== "string" || entry.length === 0) {
    throw new Error("Release CAR bundle manifest has empty entry");
  }
  if (expectedEntry !== undefined && entry !== expectedEntry) {
    throw new Error(
      `Release CAR entry mismatch: expected ${expectedEntry}, got ${entry}`,
    );
  }

  // Ensure the declared entry file actually exists inside the CAR.
  const entryStream = await bundle.readFile(entry);
  let entryHasBytes = false;
  for await (const chunk of entryStream) {
    if (chunk.byteLength > 0) {
      entryHasBytes = true;
      break;
    }
  }
  if (!entryHasBytes) {
    throw new Error(`Release CAR entry file "${entry}" is empty`);
  }

  let manifestStream;
  try {
    manifestStream = await bundle.readFile(SYSTEM_APP_MANIFEST_PATH);
  } catch (err) {
    const missing = new Error(
      `Release CAR is missing ${SYSTEM_APP_MANIFEST_PATH}: ${err instanceof Error ? err.message : String(err)}`,
    );
    missing.code = MISSING_SYSTEM_APP_MANIFEST_CODE;
    throw missing;
  }

  const manifestBytes = await readStreamBytes(
    manifestStream,
    SYSTEM_APP_MANIFEST_MAX_BYTES,
    SYSTEM_APP_MANIFEST_PATH,
  );
  const systemApp = parseSystemAppManifestJson(manifestBytes);

  if (expectedName !== undefined && systemApp.name !== expectedName) {
    throw new Error(
      `Release CAR ${SYSTEM_APP_MANIFEST_PATH} name mismatch: expected "${expectedName}", got "${systemApp.name}"`,
    );
  }
  if (expectedVersion !== undefined && systemApp.version !== expectedVersion) {
    throw new Error(
      `Release CAR ${SYSTEM_APP_MANIFEST_PATH} version mismatch: expected "${expectedVersion}", got "${systemApp.version}"`,
    );
  }

  return {
    cid,
    sha256,
    entry,
    systemApp,
  };
}
