import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@fontsource/zilla-slab/600.css";
import "@fontsource/zilla-slab/700.css";
import "@fontsource-variable/inter";
import "./styles/theme.css";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { router } from "./router";
import { bootTheme, HayzenProvider } from "./state/store";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");

// Paint in the cached theme before React mounts (dark by default) so there is no flash.
bootTheme();

createRoot(root).render(
  <StrictMode>
    <HayzenProvider>
      <RouterProvider router={router} />
    </HayzenProvider>
  </StrictMode>,
);
