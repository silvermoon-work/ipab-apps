import { bootWebApp } from "./view.js";

const container = document.getElementById("web-app");
if (!container) throw new Error("Web App view is incomplete.");
try {
  const booted = await bootWebApp(container);
  window.addEventListener(
    "pagehide",
    () => {
      booted.dispose();
    },
    { once: true },
  );
} catch (error) {
  const alert = document.createElement("p");
  alert.setAttribute("role", "alert");
  alert.textContent =
    error instanceof Error ? error.message : "Web App startup failed.";
  container.replaceChildren(alert);
  console.error(error);
}
