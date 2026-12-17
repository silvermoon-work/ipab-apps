import { runViewer } from "@ipab/viewer-sdk";
import { templateViewer } from "./app.js";

void runViewer({
  viewer: templateViewer,
}).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
