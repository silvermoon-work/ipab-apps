import { runViewer } from "@ipab/open-sdk/viewer";
import { webAppViewer } from "./app.js";

void runViewer({
  viewer: webAppViewer,
}).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
