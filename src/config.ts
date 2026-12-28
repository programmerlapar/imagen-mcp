import os from 'node:os';
import path from 'node:path';
import { ImagenError } from './errors.js';
import { isValidModelId } from './model-id.js';
import { expandHome } from './paths.js';

export interface AppConfig {
  apiKey: string | undefined;
  baseUrl: string;
  defaultModel: string | undefined;
  outputDir: string;
  cwd: string;
  referenceRoots: string[];
  timeoutMs: number;
  maxReferenceBytes: number;
  modelCacheTtlMs: number;
}

const DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';
const DEFAULT_TIMEOUT_MS = 300_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 3_600_000;
const DEFAULT_MAX_REFERENCE_MB = 25;
const MAX_REFERENCE_MB = 1_024;
const DEFAULT_MODEL_CACHE_TTL_MS = 300_000;

function parseBoundedInt(
  raw: string | undefined,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new ImagenError(
      'CONFIG_ERROR',
      `${name} must be an integer between ${min} and ${max} (received "${trimmed.slice(0, 32)}").`,
    );
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new ImagenError(
      'CONFIG_ERROR',
      `${name} must be an integer between ${min} and ${max} (received ${value}).`,
    );
  }
  return value;
}

function parseBaseUrl(raw: string | undefined): string {
  const candidate = raw?.trim() || DEFAULT_BASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new ImagenError(
      'CONFIG_ERROR',
      `OPENROUTER_BASE_URL must be a valid http(s) URL (received "${candidate.slice(0, 120)}").`,
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ImagenError(
      'CONFIG_ERROR',
      'OPENROUTER_BASE_URL must use http:// or https://.',
    );
  }
  const isLoopbackHost =
    parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === '[::1]';
  if (parsed.protocol === 'http:' && !isLoopbackHost) {
    throw new ImagenError(
      'CONFIG_ERROR',
      'OPENROUTER_BASE_URL must use HTTPS except for localhost loopback testing.',
    );
  }
  return parsed.toString().replace(/\/+$/, '');
}

function optionalValue(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  return trimmed ? trimmed : undefined;
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
  home: string = os.homedir(),
): AppConfig {
  const resolvedCwd = path.resolve(cwd);
  const apiKey = optionalValue(env.OPENROUTER_API_KEY);
  const defaultModel = optionalValue(env.OPENROUTER_IMAGE_MODEL);
  if (defaultModel !== undefined && !isValidModelId(defaultModel)) {
    throw new ImagenError(
      'CONFIG_ERROR',
      `OPENROUTER_IMAGE_MODEL must be an "author/model-slug" id such as "google/gemini-nano-banana-3" (received "${defaultModel.slice(0, 100)}").`,
    );
  }

  const rawOutputDir = optionalValue(env.IMAGEN_MCP_OUTPUT_DIR);
  const outputDir = path.resolve(
    resolvedCwd,
    expandHome(rawOutputDir ?? path.join(home, 'imagen-mcp-output'), home),
  );

  const rawRoots = env.IMAGEN_MCP_REFERENCE_ROOTS;
  const parsedRoots = (rawRoots ?? '')
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry) => path.resolve(resolvedCwd, expandHome(entry, home)));
  const referenceRoots = parsedRoots.length > 0 ? parsedRoots : [resolvedCwd];

  const timeoutMs = parseBoundedInt(
    env.IMAGEN_MCP_TIMEOUT_MS,
    'IMAGEN_MCP_TIMEOUT_MS',
    DEFAULT_TIMEOUT_MS,
    MIN_TIMEOUT_MS,
    MAX_TIMEOUT_MS,
  );
  const maxReferenceMb = parseBoundedInt(
    env.IMAGEN_MCP_MAX_REFERENCE_MB,
    'IMAGEN_MCP_MAX_REFERENCE_MB',
    DEFAULT_MAX_REFERENCE_MB,
    1,
    MAX_REFERENCE_MB,
  );

  return {
    apiKey,
    baseUrl: parseBaseUrl(env.OPENROUTER_BASE_URL),
    defaultModel,
    outputDir,
    cwd: resolvedCwd,
    referenceRoots,
    timeoutMs,
    maxReferenceBytes: maxReferenceMb * 1024 * 1024,
    modelCacheTtlMs: DEFAULT_MODEL_CACHE_TTL_MS,
  };
}
