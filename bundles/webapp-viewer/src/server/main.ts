import { runViewer } from "@ipab/viewer-sdk";
import { webAppViewer } from "./app.js";
import { closeStaticAssetsMounts } from "./static-content.js";

void runViewer({
  viewer: webAppViewer,
})
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => closeStaticAssetsMounts());
