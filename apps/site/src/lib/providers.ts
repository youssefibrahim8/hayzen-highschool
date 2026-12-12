import antigravitySvg from "@lobehub/icons-static-svg/icons/antigravity.svg?raw";
import claudeSvg from "@lobehub/icons-static-svg/icons/claude.svg?raw";
import geminiSvg from "@lobehub/icons-static-svg/icons/gemini.svg?raw";
import ollamaSvg from "@lobehub/icons-static-svg/icons/ollama.svg?raw";
import openaiSvg from "@lobehub/icons-static-svg/icons/openai.svg?raw";

/**
 * The AI Hayzen connects to, as single-colour logos (LobeHub's MIT-licensed icon set). Logos are
 * trademarks of their owners and are used only to say which services Hayzen works with
 * (see THIRD-PARTY-NOTICES.md).
 */
const clean = (svg: string) =>
  svg
    .replace(/<title>.*?<\/title>/, "")
    .replace(/\s(height|width)="1em"/g, ' height="100%" width="100%"')
    .replace(/\sstyle="[^"]*"/, "");

export const PROVIDERS = [
  { name: "Claude Code", svg: clean(claudeSvg) },
  { name: "Codex and ChatGPT", svg: clean(openaiSvg) },
  { name: "Antigravity", svg: clean(antigravitySvg) },
  { name: "Gemini", svg: clean(geminiSvg) },
  { name: "Ollama", svg: clean(ollamaSvg) },
] as const;
