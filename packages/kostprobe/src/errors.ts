export const ERROR_CODES = [
  "E_PATH",
  "E_SCRIPT",
  "E_SCHEMA",
  "E_NOT_FOUND",
  "E_ROUND_STATE",
  "E_BASE_CHANGED",
  "E_CHECK",
  "E_TAILWIND",
  "E_BROWSER",
  "E_NO_SHARE_ADAPTER",
  "E_SHARE",
  "E_TUNNEL",
  "E_DAEMON",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/** The only error type we throw across module boundaries (spec §5). `hint` says what to do next. */
export class KpError extends Error {
  readonly code: ErrorCode;
  readonly hint: string;

  constructor(code: ErrorCode, message: string, hint: string) {
    super(message);
    this.name = "KpError";
    this.code = code;
    this.hint = hint;
  }

  toJSON(): { code: ErrorCode; message: string; hint: string } {
    return { code: this.code, message: this.message, hint: this.hint };
  }
}
