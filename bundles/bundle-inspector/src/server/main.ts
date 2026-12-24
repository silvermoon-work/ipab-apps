import { runKernelApp } from "@ipab/app-sdk";
import { createBundleInspectorKernelApp } from "./app.js";

await runKernelApp(createBundleInspectorKernelApp());
