import type { WikiModel } from "../shared/model.js";

export function wikiTarget(
  path: string,
  kind: string,
  id: string,
  label: string,
  excerpt = label,
) {
  return {
    "data-ipab-target": `wiki/${encodeURIComponent(path)}/${kind}/${encodeURIComponent(id)}`,
    "data-ipab-label": label,
    "data-ipab-kind": kind,
    "data-ipab-excerpt": excerpt.slice(0, 400),
  };
}

export function citationPage(locator: string): string | null {
  const match = /^wiki\/([^/]+)\//.exec(locator);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

export function isWikiCitationValid(
  locator: string,
  model: WikiModel | null,
): boolean {
  if (!model) return false;
  const path = citationPage(locator);
  if (!path) return false;
  return Object.hasOwn(model.pages, path);
}
