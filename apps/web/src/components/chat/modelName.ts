/** Display names never leave the renderer as model IDs. Providers receive their exact catalog ID. */
const BRANDS: Readonly<Record<string, string>> = {
  claude: "Claude",
  gpt: "GPT",
  gemini: "Gemini",
  deepseek: "DeepSeek",
  llama: "Llama",
  qwen: "Qwen",
  mistral: "Mistral",
  grok: "Grok",
  kimi: "Kimi",
};

function words(slug: string): string[] {
  const parts = slug
    .replace(/-\d{8}$/, "")
    .split(/[-\s]+/)
    .filter(Boolean);
  const merged: string[] = [];
  for (const part of parts) {
    const prev = merged.at(-1);
    if (prev !== undefined && /^\d{1,2}$/.test(part) && /^\d{1,2}(\.\d{1,2})?$/.test(prev))
      merged[merged.length - 1] = `${prev}.${part}`;
    else merged.push(part);
  }
  return merged;
}

function word(w: string): string {
  const brand = BRANDS[w.toLowerCase()];
  if (brand) return brand;
  if (/^v\d/.test(w)) return `V${w.slice(1)}`;
  if (/^o\d/.test(w) || /^\d/.test(w)) return w;
  return w.charAt(0).toUpperCase() + w.slice(1);
}

export function modelFullName(slug: string): string {
  const id = slug.trim();
  if (!id) return id;
  const bare = id.split("/").at(-1) ?? id;
  if (bare === "default") return "Default model";
  const family =
    /^(?:claude[-\s]+)?(?:opus|sonnet|haiku|fable)\b|^(?:claude|gpt|gemini)[-\s]/i.test(bare);
  if (!family && /[A-Z\s]/.test(bare)) return bare;
  if (!family && /^(?:qwen|llama|gemma)[\d.]+(?::[\w.-]+)?$/i.test(bare)) {
    const match = /^([a-z]+)([\d.]+)(?::([\w.-]+))?$/i.exec(bare)!;
    return [word(match[1]!), match[2], match[3]?.replace(/b$/i, "B")].filter(Boolean).join(" ");
  }
  const ws = words(bare);
  const named = ws.map(word);
  if (ws[0]?.toLowerCase() === "gpt" && ws[1] && /^\d/.test(ws[1]))
    return [`GPT-${ws[1]}`, ...named.slice(2)].join(" ");
  const full = named.join(" ");
  const withFamily = /^(opus|sonnet|haiku|fable)\b/i.test(bare) ? `Claude ${full}` : full;
  return withFamily.startsWith("Gemini ")
    ? withFamily.replace(/\bFlash Lite\b/gi, "Flash-Lite")
    : withFamily;
}

/** Preserve real provider branding, but humanize labels that are just repeated machine IDs. */
export function catalogModelName(id: string, displayName?: string): string {
  const label = displayName?.trim();
  return modelFullName(label || id);
}

export function modelShortName(slug: string, displayName?: string): string {
  const full = catalogModelName(slug, displayName);
  return full.replace(
    /^Claude\s+(?=\S)|^GPT[-‐‑–](?=\d+(?:\.\d+)?\s+(?:Astra|Sol|Terra|Luna)\b)/,
    "",
  );
}
