import { createRoot } from "react-dom/client";
import { bootViewer, type ViewerRuntime } from "@ipab/viewer-sdk/view";
import type { WikiModel } from "../shared/model.js";
import { WikiApp } from "./WikiApp.js";

const container = document.getElementById("root") ?? document.body;

void bootViewer<WikiModel, HTMLElement>({
  appInfo: { name: "ipab-wiki-viewer", version: "0.1.0" },
  container,
  mount: (el: HTMLElement, runtime: ViewerRuntime<WikiModel>) => {
    const root = createRoot(el);
    root.render(<WikiApp runtime={runtime} />);
    return () => {
      root.unmount();
    };
  },
});
