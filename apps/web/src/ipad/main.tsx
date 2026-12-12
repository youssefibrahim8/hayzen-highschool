import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@fontsource/zilla-slab/600.css";
import "@fontsource/zilla-slab/700.css";
import "@fontsource-variable/inter";
import "../styles/theme.css";
import "./ipad.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { IpadApp } from "./IpadApp";
import { installPenTracker } from "./palm";

const root = document.getElementById("root");
// The iPad and phone always wear the stock folder look.
document.documentElement.toggleAttribute("data-folder", true);
if (!root) throw new Error("Missing #root");

// The chrome follows the iPad's appearance; pages stay white paper either way.
const dark = window.matchMedia("(prefers-color-scheme: dark)");
const applyScheme = () => document.documentElement.classList.toggle("dark", dark.matches);
applyScheme();
dark.addEventListener("change", applyScheme);

// Before any page renders: the Pencil-vs-hand rules need to have seen every pointer.
installPenTracker();

createRoot(root).render(
  <StrictMode>
    <IpadApp />
  </StrictMode>,
);
