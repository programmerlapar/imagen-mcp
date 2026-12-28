import { randomBytes } from 'node:crypto';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ImagenError, errorMessage } from './errors.js';
import { expandHome } from './paths.js';

export interface ReferenceImage {
  type: 'image_url';
  image_url: { url: string };
}

export interface GeneratedImageInput {
  b64_json?: string;
  url?: string;
  media_type?: string;
}

export interface SaveGeneratedImageOptions {
  image: GeneratedImageInput;
  outputDir: string;
  index: number;
  total: number;
  filenamePrefix?: string;
  requestedFormat?: string;
}

export interface SavedImage {
  path: string;
  media_type: string;
  bytes: number;
}

export interface LoadReferenceOptions {
  cwd: string;
  roots: string[];
  maxBytes: number;
  home?: string;
}

const MIME_TO_EXTENSION: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
};

const EXTENSION_TO_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
};

const FORMAT_TO_EXTENSION: Record<string, string> = {
  png: 'png',
  jpeg: 'jpg',
  jpg: 'jpg',
  webp: 'webp',
  gif: 'gif',
  svg: 'svg',
};

const SUPPORTED_REFERENCE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

const MAX_UNIQUE_ATTEMPTS = 1_000;

export function sniffImageMime(buffer: Uint8Array): string | undefined {
  if (buffer.length >= 8) {
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (png.every((byte, index) => buffer[index] === byte)) {
      return 'image/png';
    }
  }
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return 'image/jpeg';
  }
  if (buffer.length >= 6) {
    const signature = Buffer.from(buffer.subarray(0, 6)).toString('ascii');
    if (signature === 'GIF87a' || signature === 'GIF89a') {
      return 'image/gif';
    }
  }
  if (buffer.length >= 12) {
    const riff = Buffer.from(buffer.subarray(0, 4)).toString('ascii');
    const webp = Buffer.from(buffer.subarray(8, 12)).toString('ascii');
    if (riff === 'RIFF' && webp === 'WEBP') {
      return 'image/webp';
    }
  }
  if (buffer.length > 0) {
    const head = Buffer.from(buffer.subarray(0, 1024)).toString('utf8').trimStart();
    if (
      (head.startsWith('<?xml') || head.startsWith('<svg')) &&
      /<svg[\s>]/i.test(head)
    ) {
      return 'image/svg+xml';
    }
  }
  return undefined;
}

function normalizeMediaType(mediaType: string | undefined): string | undefined {
  const normalized = mediaType?.split(';')[0]?.trim().toLowerCase();
  return normalized && normalized.length > 0 ? normalized : undefined;
}

export function extensionForImage(
  mediaType: string | undefined,
  sniffedMime: string | undefined,
  requestedFormat?: string,
): string {
  const normalizedMedia = normalizeMediaType(mediaType);
  if (normalizedMedia && MIME_TO_EXTENSION[normalizedMedia]) {
    return MIME_TO_EXTENSION[normalizedMedia] as string;
  }
  if (sniffedMime && MIME_TO_EXTENSION[sniffedMime]) {
    return MIME_TO_EXTENSION[sniffedMime] as string;
  }
  const formatExtension = requestedFormat
    ? FORMAT_TO_EXTENSION[requestedFormat.trim().toLowerCase()]
    : undefined;
  if (formatExtension) {
    return formatExtension;
  }
  throw new ImagenError(
    'INVALID_RESPONSE',
    'Could not determine the generated image format (missing media_type and unrecognized image bytes).',
  );
}

export function sanitizeFilenamePrefix(prefix: string): string {
  const withoutExtension = prefix.trim().replace(/\.(png|jpe?g|webp|gif|svg)$/i, '');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(withoutExtension)) {
    throw new ImagenError(
      'INVALID_INPUT',
      'filename_prefix must be 1-80 characters using letters, numbers, dots, dashes, or underscores, with no path separators and no leading dot.',
    );
  }
  return withoutExtension;
}

function timestampForFilename(date: Date = new Date()): string {
  const iso = date.toISOString();
  return `${iso.slice(0, 10).replace(/-/g, '')}-${iso.slice(11, 19).replace(/:/g, '')}`;
}

export function resolveOutputDirectory(
  fallbackDir: string,
  requestedDir: string | undefined,
  cwd: string,
  home: string = os.homedir(),
): string {
  const chosen = requestedDir?.trim() ? requestedDir.trim() : fallbackDir;
  return path.resolve(cwd, expandHome(chosen, home));
}

export async function prepareOutputDirectory(outputDir: string): Promise<string> {
  const resolved = path.resolve(outputDir);
  try {
    await mkdir(resolved, { recursive: true });
  } catch (error) {
    throw new ImagenError(
      'FILE_ERROR',
      `Could not create output directory "${resolved}": ${errorMessage(error)}`,
      { cause: error },
    );
  }
  return resolved;
}

function decodeBase64Image(b64: string): Buffer {
  const normalized = b64.replace(/\s+/g, '');
  if (
    normalized.length === 0 ||
    normalized.length % 4 === 1 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)
  ) {
    throw new ImagenError(
      'INVALID_RESPONSE',
      'OpenRouter returned invalid base64 image data.',
    );
  }
  const buffer = Buffer.from(normalized, 'base64');
  if (buffer.length === 0) {
    throw new ImagenError(
      'INVALID_RESPONSE',
      'OpenRouter returned empty base64 image data.',
    );
  }
  return buffer;
}

export async function saveGeneratedImage(
  options: SaveGeneratedImageOptions,
): Promise<SavedImage> {
  const { image, index, total } = options;
  if (index < 0 || total < 1 || index >= total) {
    throw new ImagenError(
      'INVALID_INPUT',
      'Image index must be within the requested image count.',
    );
  }

  let buffer: Buffer;
  const mediaType: string | undefined = normalizeMediaType(image.media_type);

  if (typeof image.b64_json === 'string' && image.b64_json.length > 0) {
    buffer = decodeBase64Image(image.b64_json);
  } else if (typeof image.url === 'string' && image.url.length > 0) {
    throw new ImagenError(
      'INVALID_RESPONSE',
      'OpenRouter returned a URL-only image response. URL responses are not downloaded; request b64_json output instead.',
    );
  } else {
    throw new ImagenError(
      'INVALID_RESPONSE',
      'OpenRouter returned an image item without url or b64_json data.',
    );
  }

  if (buffer.length === 0) {
    throw new ImagenError('INVALID_RESPONSE', 'Generated image data was empty.');
  }

  const sniffedMime = sniffImageMime(buffer);
  const extension = extensionForImage(
    mediaType,
    sniffedMime,
    options.requestedFormat,
  );
  const resolvedMediaType =
    mediaType ??
    sniffedMime ??
    EXTENSION_TO_MIME[extension] ??
    'application/octet-stream';

  const prefix = options.filenamePrefix
    ? sanitizeFilenamePrefix(options.filenamePrefix)
    : `image-${timestampForFilename()}-${randomBytes(3).toString('hex')}`;
  const baseName = total > 1 ? `${prefix}-${index + 1}` : prefix;
  const resolvedOutputDir = await prepareOutputDirectory(options.outputDir);

  for (let attempt = 0; attempt < MAX_UNIQUE_ATTEMPTS; attempt += 1) {
    const suffix = attempt === 0 ? '' : `-${attempt + 1}`;
    const candidate = path.join(resolvedOutputDir, `${baseName}${suffix}.${extension}`);
    try {
      await writeFile(candidate, buffer, { flag: 'wx' });
      return {
        path: candidate,
        media_type: resolvedMediaType,
        bytes: buffer.length,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        continue;
      }
      throw new ImagenError(
        'FILE_ERROR',
        `Could not write image to "${candidate}": ${errorMessage(error)}`,
        { cause: error },
      );
    }
  }

  throw new ImagenError(
    'FILE_ERROR',
    `Could not find a unique filename in "${resolvedOutputDir}" after ${MAX_UNIQUE_ATTEMPTS} attempts.`,
  );
}

function isInsideRoot(realRoot: string, realFile: string): boolean {
  const relative = path.relative(realRoot, realFile);
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

async function resolveRoot(root: string, cwd: string, home: string): Promise<string> {
  const resolved = path.resolve(cwd, expandHome(root, home));
  try {
    return await realpath(resolved);
  } catch {
    return resolved;
  }
}

function isUrlLike(value: string): boolean {
  if (/^[A-Za-z]:[\\/]/.test(value)) {
    return false;
  }
  return /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value);
}

export async function loadReferenceImage(
  value: string,
  options: LoadReferenceOptions,
): Promise<ReferenceImage> {
  const raw = value.trim();
  if (raw.length === 0) {
    throw new ImagenError('INVALID_INPUT', 'Reference image path or URL must not be empty.');
  }

  if (isUrlLike(raw)) {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new ImagenError(
        'REFERENCE_UNSUPPORTED',
        'Reference must be a local image path or an http(s) URL.',
      );
    }
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return { type: 'image_url', image_url: { url: raw } };
    }
    throw new ImagenError(
      'REFERENCE_UNSUPPORTED',
      'Reference URLs must use http:// or https://. Pass local images as file paths; inline data: URLs and file:// URLs are not accepted.',
    );
  }

  const home = options.home ?? os.homedir();
  const resolved = path.resolve(options.cwd, expandHome(raw, home));
  let realFile: string;
  try {
    realFile = await realpath(resolved);
  } catch (error) {
    throw new ImagenError(
      'REFERENCE_NOT_FOUND',
      `Reference image not found: ${raw}`,
      { cause: error },
    );
  }

  let allowed = false;
  for (const root of options.roots) {
    const realRoot = await resolveRoot(root, options.cwd, home);
    if (isInsideRoot(realRoot, realFile)) {
      allowed = true;
      break;
    }
  }
  if (!allowed) {
    throw new ImagenError(
      'REFERENCE_NOT_ALLOWED',
      `Reference image "${raw}" is outside the allowed reference roots (${options.roots.join(', ')}). Move it under an allowed root, add directories to IMAGEN_MCP_REFERENCE_ROOTS, or pass an http(s) URL.`,
    );
  }

  let stats;
  try {
    stats = await stat(realFile);
  } catch (error) {
    throw new ImagenError(
      'REFERENCE_NOT_FOUND',
      `Could not read reference image "${raw}": ${errorMessage(error)}`,
      { cause: error },
    );
  }
  if (!stats.isFile()) {
    throw new ImagenError(
      'REFERENCE_NOT_FOUND',
      `Reference image path is not a regular file: ${raw}`,
    );
  }
  if (stats.size === 0) {
    throw new ImagenError(
      'REFERENCE_UNSUPPORTED',
      `Reference image is empty: ${raw}`,
    );
  }
  if (stats.size > options.maxBytes) {
    throw new ImagenError(
      'REFERENCE_UNSUPPORTED',
      `Reference image "${raw}" is too large (${stats.size} bytes; maximum ${options.maxBytes} bytes). Set IMAGEN_MCP_MAX_REFERENCE_MB to allow larger files.`,
    );
  }

  let buffer: Buffer;
  try {
    buffer = await readFile(realFile);
  } catch (error) {
    throw new ImagenError(
      'REFERENCE_NOT_FOUND',
      `Could not read reference image "${raw}": ${errorMessage(error)}`,
      { cause: error },
    );
  }
  const mime = sniffImageMime(buffer);
  if (!mime || !SUPPORTED_REFERENCE_MIMES.has(mime)) {
    throw new ImagenError(
      'REFERENCE_UNSUPPORTED',
      `Reference image "${raw}" must be a PNG, JPEG, WebP, or GIF file (detected ${mime ?? 'unknown type'}).`,
    );
  }

  return {
    type: 'image_url',
    image_url: {
      url: `data:${mime};base64,${buffer.toString('base64')}`,
    },
  };
}
