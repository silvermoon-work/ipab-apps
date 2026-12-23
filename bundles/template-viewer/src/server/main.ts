import { runKernelApp } from "@ipab/app-sdk";
import { createTemplateViewerKernelApp } from "./app.js";

void runKernelApp(createTemplateViewerKernelApp()).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
