import { createElement, type ReactElement } from "react";
import { isTemplateBundleViewData } from "./model.js";
import { TemplateViewer } from "./TemplateViewer.js";

export type TemplateViewerComponent = (props: {
  readonly data: unknown;
  readonly onDomChange?: () => void;
}) => ReactElement;

export const viewer: TemplateViewerComponent = ({ data, onDomChange }) => {
  if (!isTemplateBundleViewData(data)) {
    return createElement(
      "p",
      { role: "alert", className: "tv-render-error" },
      "Invalid template viewer payload.",
    );
  }
  return createElement(TemplateViewer, {
    data,
    ...(onDomChange ? { onDomChange } : {}),
  });
};
