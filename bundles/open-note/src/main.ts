import { runViewer } from "@ipab/viewer-sdk";
import { noteViewer } from "./app.js";

void runViewer({ viewer: noteViewer }).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Open Note failed");
  process.exitCode = 1;
});
