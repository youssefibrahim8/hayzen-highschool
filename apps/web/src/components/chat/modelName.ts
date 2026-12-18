/**
 * Human names for model ids, the way t3code shows them: "claude-opus-5-5" reads "Claude Opus 5.5"
 * in a list and "Opus 5.5" on the composer button.
 */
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

/** Prefixes a short name drops because the provider's logo already says it. */
const FAMILY_PREFIX = "Claude ";

function words(slug: string): string[] {
  const parts = slug
    .replace(/-\d{8}$/, "")
    .split("-")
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
  const brand = BRANDS[w];
  if (brand) return brand;
  if (/^v\d/.test(w)) return `V${w.slice(1)}`;
  if (/^o\d/.test(w) || /^\d/.test(w)) return w;
  return w.charAt(0).toUpperCase() + w.slice(1);
}

export function modelFullName(slug: string): string {
  const id = slug.trim();
  if (!id || /[A-Z\s]/.test(id)) return id;
  const ws = words(id);
  const named = ws.map(word);
  // "GPT-6.2" keeps its dash, as OpenAI writes it.
  if (ws[0] === "gpt" && ws[1] && /^\d/.test(ws[1]))
    return [`GPT-${ws[1]}`, ...named.slice(2)].join(" ");
  const full = named.join(" ");
  return /^(opus|sonnet|haiku)\b/.test(id) ? `Claude ${full}` : full;
}

export function modelShortName(slug: string): string {
  const full = modelFullName(slug);
  return full.startsWith(FAMILY_PREFIX) && full.length > FAMILY_PREFIX.length
    ? full.slice(FAMILY_PREFIX.length)
    : full;
}
