export const PROTOCOL_VERSION = 1;

export const MAX_OFFLINE_NOTEBOOK_PAGES = 128;
export const MAX_OFFLINE_SAVED_INK = 256;
export const MAX_OFFLINE_PENDING_INK = 200;
export const OFFLINE_NOTEBOOK_BYTE_LIMIT = 1_048_576;

export type RpcErrorCode =
  | "NotFound"
  | "Invalid"
  | "Conflict"
  | "Unauthorized"
  | "Unavailable"
  | "Internal";

export interface RpcError {
  readonly code: RpcErrorCode;
  readonly message: string;
  readonly details?: unknown;
}

export class HayzenRpcError extends Error {
  readonly code: RpcErrorCode;
  readonly details?: unknown;

  constructor(code: RpcErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "HayzenRpcError";
    this.code = code;
    this.details = details;
  }

  toJSON(): RpcError {
    return this.details === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, details: this.details };
  }
}

/** One exact course code such as "EXAM 101" or "exam-1010A". */
export const COURSE_CODE_PATTERN = /^[A-Za-z]{2,8}[ -]?\d{2,6}[A-Za-z]{0,3}$/;

/** Longest excerpt an Ask context item carries, such as the text inside a lasso selection. */
export const CONTEXT_EXCERPT_MAX_CHARS = 1000;

/** Mime type of a notebook "material": it has no file, only pages and ink. */
export const NOTEBOOK_MIME_TYPE = "application/vnd.hayzen.notebook";

/** Hard ceiling on pages in a single notebook (active + recently removed). */
export const MAX_NOTEBOOK_PAGES = 500;

// Theme-pack whitelists and colour checks: zero Zod, so apps/web and @hayzen/core can use them at runtime.
export * from "./theme-pack.js";

/** The desktop lecture-audio recorder and its authenticated local RPC have the same hard limits. */
export const LECTURE_AUDIO_MAX_BYTES = 12 * 1024 * 1024;
export const LECTURE_AUDIO_MAX_MS = 60 * 60 * 1_000;
