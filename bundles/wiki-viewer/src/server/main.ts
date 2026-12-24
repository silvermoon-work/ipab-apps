import { runEditableViewer } from "./editable-runtime.js";
import { createWikiViewerDefinition } from "./app.js";

await runEditableViewer({
  viewer: ({ readAppAsset }) =>
    createWikiViewerDefinition(
      readAppAsset !== undefined ? { readAsset: readAppAsset } : {},
    ),
});
