export type ImagenErrorCode =
  | 'CONFIG_ERROR'
  | 'MISSING_API_KEY'
  | 'INVALID_MODEL'
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'MODEL_NOT_FOUND'
  | 'UNAUTHORIZED'
  | 'INSUFFICIENT_CREDITS'
  | 'FORBIDDEN'
  | 'BAD_REQUEST'
  | 'RATE_LIMITED'
  | 'UPSTREAM_ERROR'
  | 'HTTP_ERROR'
  | 'NETWORK_ERROR'
  | 'TIMEOUT'
  | 'INVALID_RESPONSE'
  | 'REFERENCE_NOT_ALLOWED'
  | 'REFERENCE_NOT_FOUND'
  | 'REFERENCE_UNSUPPORTED'
  | 'FILE_ERROR';

export class ImagenError extends Error {
  readonly code: ImagenErrorCode;
  readonly status?: number;

  constructor(
    code: ImagenErrorCode,
    message: string,
    options: { status?: number; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ImagenError';
    this.code = code;
    if (options.status !== undefined) {
      this.status = options.status;
    }
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
