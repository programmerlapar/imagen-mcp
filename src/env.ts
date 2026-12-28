import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ImagenError } from './errors.js';
import { expandHome } from './paths.js';

const PROJECT_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const DEFAULT_ENV_FILE = path.join(PROJECT_ROOT, '.env');

function parseEnvValue(raw: string): string {
  const value = raw.trim();
  if (value.startsWith('"') || value.startsWith("'")) {
    const quote = value[0];
    let end = 1;
    while (end < value.length) {
      if (quote === '"' && value[end] === '\\') {
        end += 2;
        continue;
      }
      if (value[end] === quote) {
        break;
      }
      end += 1;
    }
    if (end < value.length) {
      const inner = value.slice(1, end);
      return quote === '"' ? inner.replace(/\\(["\\])/g, '$1') : inner;
    }
  }
  const comment = /\s#/.exec(value);
  return comment ? value.slice(0, comment.index).trimEnd() : value;
}

export function parseEnvFile(content: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    if (line.startsWith('export ')) {
      line = line.slice('export '.length).trimStart();
    }
    const eq = line.indexOf('=');
    if (eq <= 0) {
      continue;
    }
    const key = line.slice(0, eq).trim();
    if (!ENV_KEY_PATTERN.test(key)) {
      continue;
    }
    parsed[key] = parseEnvValue(line.slice(eq + 1));
  }
  return parsed;
}

export function resolveEnvFilePath(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const configured = env.IMAGEN_MCP_ENV_FILE;
  if (configured !== undefined) {
    const trimmed = configured.trim();
    return trimmed ? path.resolve(PROJECT_ROOT, expandHome(trimmed)) : undefined;
  }
  return DEFAULT_ENV_FILE;
}

export interface LoadProjectEnvFileOptions {
  env?: NodeJS.ProcessEnv;
  envFile?: string;
}

export function loadProjectEnvFile(
  options: LoadProjectEnvFileOptions = {},
): string | undefined {
  const env = options.env ?? process.env;
  let filePath: string | undefined;
  if (options.envFile !== undefined) {
    const trimmed = options.envFile.trim();
    filePath = trimmed ? path.resolve(PROJECT_ROOT, expandHome(trimmed)) : undefined;
  } else {
    filePath = resolveEnvFilePath(env);
  }
  if (!filePath) {
    return undefined;
  }

  let content: string;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw new ImagenError(
      'CONFIG_ERROR',
      `Could not read env file "${filePath}": ${(error as Error).message}`,
    );
  }

  for (const [key, value] of Object.entries(parseEnvFile(content))) {
    const current = env[key];
    if (current === undefined || current === '') {
      env[key] = value;
    }
  }
  return filePath;
}
