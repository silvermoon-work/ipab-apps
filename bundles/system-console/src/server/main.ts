import { runKernelApp } from "@ipab/app-sdk";
import { createSystemConsoleKernelApp } from "./app.js";

await runKernelApp(createSystemConsoleKernelApp());
