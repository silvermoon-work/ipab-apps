import { runKernelApp } from "@ipab/app-sdk";
import { createWebAppKernelApp } from "./app.js";

void runKernelApp(createWebAppKernelApp()).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
