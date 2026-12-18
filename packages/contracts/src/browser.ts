import { z } from "zod";
import { UniversityIdSchema } from "./domain.js";

export const BrowserCommandSchema = z.object({
  id: z.string().min(1).max(220),
  action: z.enum([
    "create",
    "bounds",
    "hide",
    "close",
    "back",
    "forward",
    "reload",
    "navigate",
    "take",
    "release",
    "share",
  ]),
  url: z.string().max(2048).optional(),
  universityId: UniversityIdSchema.optional(),
  rect: z
    .object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
    .optional(),
});
export type BrowserCommand = z.infer<typeof BrowserCommandSchema>;
export interface BrowserState {
  id: string;
  title: string;
  url: string;
  loading: boolean;
  agent: boolean;
  controlled: boolean;
  error?: string;
  excerpt?: string;
}
export const BrowserActionSchema = z.object({
  action: z.enum([
    "tabs",
    "open",
    "navigate",
    "search",
    "snapshot",
    "extract",
    "click",
    "type",
    "screenshot",
    "images",
    "focus_image",
  ]),
  tabId: z.string().max(220).optional(),
  url: z.string().max(2048).optional(),
  text: z.string().min(1).max(500).optional(),
  engine: z.enum(["web", "youtube", "images"]).optional(),
  ref: z.number().int().min(0).max(99).optional(),
});
export type BrowserAction = z.infer<typeof BrowserActionSchema>;
export type ResearchBrowser = (
  threadId: string,
  request: BrowserAction,
  signal: AbortSignal,
) => Promise<unknown>;
