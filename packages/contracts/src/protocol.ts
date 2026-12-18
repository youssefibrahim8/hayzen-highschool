export const PROTOCOL_VERSION = 1;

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

/** Mime type of a notebook "material": it has no file, only pages and ink. */
export const NOTEBOOK_MIME_TYPE = "application/vnd.hayzen.notebook";

// Theme-pack whitelists and colour checks: zero Zod, so apps/web and @hayzen/core can use them at runtime.
export * from "./theme-pack.js";
