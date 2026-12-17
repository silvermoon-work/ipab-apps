import { createElement, type ReactElement } from "react";
import { isTemplateBundleViewData, type TemplateViewState } from "./model.js";
import { TemplateViewer } from "./TemplateViewer.js";

export type TemplateViewerComponent = (props: {
  readonly data: unknown;
  readonly onDomChange?: () => void;
  readonly viewState?: TemplateViewState | null;
  readonly onViewStateChange?: (next: TemplateViewState) => void;
  readonly onRegisterFocusTarget?: (
    handler: ((locator: string) => void) | null,
  ) => void;
}) => ReactElement;

export const viewer: TemplateViewerComponent = ({
  data,
  onDomChange,
  viewState,
  onViewStateChange,
  onRegisterFocusTarget,
}) => {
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
    ...(viewState !== undefined ? { viewState } : {}),
    ...(onViewStateChange ? { onViewStateChange } : {}),
    ...(onRegisterFocusTarget ? { onRegisterFocusTarget } : {}),
  });
};
