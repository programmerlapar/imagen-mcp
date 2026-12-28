import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ImagenError } from '../src/errors.js';
import {
  loadReferenceImage,
  saveGeneratedImage,
  sanitizeFilenamePrefix,
  sniffImageMime,
} from '../src/files.js';
import { PNG_BYTES } from './helpers.js';

const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const GIF_BYTES = Buffer.from('GIF89a\x01\x00\x01\x00', 'binary');
const WEBP_BYTES = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ', 'binary');

describe('image file helpers', () => {
  let tempDir: string;
  let projectDir: string;
  let outsideDir: string;

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'imagen-mcp-files-'));
    projectDir = path.join(tempDir, 'project');
    outsideDir = path.join(tempDir, 'outside');
    await writeFile(path.join(tempDir, '.keep'), '');
    const { mkdir } = await import('node:fs/promises');
    await mkdir(projectDir, { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    await writeFile(path.join(projectDir, 'reference.png'), PNG_BYTES);
    await writeFile(path.join(projectDir, 'notes.txt'), 'not an image');
    await writeFile(path.join(outsideDir, 'secret.png'), PNG_BYTES);
  });

  after(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('sniffs supported image signatures', () => {
    assert.equal(sniffImageMime(PNG_BYTES), 'image/png');
    assert.equal(sniffImageMime(JPEG_BYTES), 'image/jpeg');
    assert.equal(sniffImageMime(GIF_BYTES), 'image/gif');
    assert.equal(sniffImageMime(WEBP_BYTES), 'image/webp');
    assert.equal(sniffImageMime(Buffer.from('hello world')), undefined);
  });

  it('turns local reference images inside allowed roots into data URLs', async () => {
    const result = await loadReferenceImage('reference.png', {
      cwd: projectDir,
      roots: [projectDir],
      maxBytes: 1024,
    });

    assert.deepEqual(result, {
      type: 'image_url',
      image_url: {
        url: `data:image/png;base64,${PNG_BYTES.toString('base64')}`,
      },
    });
  });

  it('returns http(s) reference URLs unchanged', async () => {
    const result = await loadReferenceImage('https://example.com/photo.jpg', {
      cwd: projectDir,
      roots: [projectDir],
      maxBytes: 1024,
    });
    assert.deepEqual(result, {
      type: 'image_url',
      image_url: { url: 'https://example.com/photo.jpg' },
    });
  });

  it('rejects references outside allowed roots, including traversal paths', async () => {
    for (const reference of [
      '../outside/secret.png',
      path.join(outsideDir, 'secret.png'),
    ]) {
      await assert.rejects(
        () =>
          loadReferenceImage(reference, {
            cwd: projectDir,
            roots: [projectDir],
            maxBytes: 1024,
          }),
        (error: unknown) =>
          error instanceof ImagenError && error.code === 'REFERENCE_NOT_ALLOWED',
      );
    }
  });

  it('rejects missing, non-image, oversized, and unsupported reference schemes', async () => {
    const options = { cwd: projectDir, roots: [projectDir], maxBytes: 8 };
    await assert.rejects(
      () => loadReferenceImage('missing.png', options),
      (error: unknown) =>
        error instanceof ImagenError && error.code === 'REFERENCE_NOT_FOUND',
    );
    await assert.rejects(
      () => loadReferenceImage('notes.txt', options),
      (error: unknown) =>
        error instanceof ImagenError && error.code === 'REFERENCE_UNSUPPORTED',
    );
    await assert.rejects(
      () => loadReferenceImage('reference.png', options),
      (error: unknown) =>
        error instanceof ImagenError && error.code === 'REFERENCE_UNSUPPORTED',
    );
    await assert.rejects(
      () =>
        loadReferenceImage('file:///etc/passwd', options),
      (error: unknown) =>
        error instanceof ImagenError && error.code === 'REFERENCE_UNSUPPORTED',
    );
    await assert.rejects(
      () =>
        loadReferenceImage('data:image/png;base64,AAAA', options),
      (error: unknown) =>
        error instanceof ImagenError && error.code === 'REFERENCE_UNSUPPORTED',
    );
  });

  it('normalizes filename prefixes safely', () => {
    assert.equal(sanitizeFilenamePrefix('hero'), 'hero');
    assert.equal(sanitizeFilenamePrefix('hero.png'), 'hero');
    assert.equal(sanitizeFilenamePrefix('my-image_2'), 'my-image_2');
    for (const invalid of ['../hero', 'hero/shot', '', '.hidden', 'a b']) {
      assert.throws(
        () => sanitizeFilenamePrefix(invalid),
        (error: unknown) =>
          error instanceof ImagenError && error.code === 'INVALID_INPUT',
      );
    }
  });

  it('decodes b64_json, writes unique files, and reports metadata', async () => {
    const outputDir = path.join(tempDir, 'out-b64');
    const image = {
      b64_json: PNG_BYTES.toString('base64'),
      media_type: 'image/png',
    };

    const first = await saveGeneratedImage({
      image,
      outputDir,
      filenamePrefix: 'hero',
      index: 0,
      total: 1,
    });
    const second = await saveGeneratedImage({
      image,
      outputDir,
      filenamePrefix: 'hero',
      index: 0,
      total: 1,
    });

    assert.equal(path.basename(first.path), 'hero.png');
    assert.equal(first.media_type, 'image/png');
    assert.equal(first.bytes, PNG_BYTES.length);
    assert.equal(path.basename(second.path), 'hero-2.png');

    const { readFile } = await import('node:fs/promises');
    assert.deepEqual(await readFile(first.path), PNG_BYTES);
  });

  it('indexes multi-image filenames and infers formats when media_type is absent', async () => {
    const outputDir = path.join(tempDir, 'out-multi');
    const first = await saveGeneratedImage({
      image: { b64_json: JPEG_BYTES.toString('base64') },
      outputDir,
      filenamePrefix: 'pair',
      index: 0,
      total: 2,
    });
    const second = await saveGeneratedImage({
      image: { b64_json: GIF_BYTES.toString('base64') },
      outputDir,
      filenamePrefix: 'pair',
      index: 1,
      total: 2,
    });

    assert.equal(path.basename(first.path), 'pair-1.jpg');
    assert.equal(first.media_type, 'image/jpeg');
    assert.equal(path.basename(second.path), 'pair-2.gif');
    assert.equal(second.media_type, 'image/gif');

    const defaultNamed = await saveGeneratedImage({
      image: { b64_json: JPEG_BYTES.toString('base64'), media_type: 'image/jpeg' },
      outputDir,
      index: 0,
      total: 1,
    });
    assert.match(path.basename(defaultNamed.path), /^image-\d{8}-\d{6}-[a-f0-9]{6}\.jpg$/);
  });

  it('rejects URL-only image responses without fetching provider-controlled URLs', async () => {
    await assert.rejects(
      () =>
        saveGeneratedImage({
          image: { url: 'http://127.0.0.1:1/private-resource' },
          outputDir: path.join(tempDir, 'out-url'),
          index: 0,
          total: 1,
        }),
      (error: unknown) =>
        error instanceof ImagenError &&
        error.code === 'INVALID_RESPONSE' &&
        error.message.includes('URL responses are not downloaded'),
    );
  });

  it('rejects invalid base64 and unknown image formats', async () => {
    await assert.rejects(
      () =>
        saveGeneratedImage({
          image: { b64_json: '***not-base64***', media_type: 'image/png' },
          outputDir: path.join(tempDir, 'out-invalid'),
          index: 0,
          total: 1,
        }),
      (error: unknown) =>
        error instanceof ImagenError && error.code === 'INVALID_RESPONSE',
    );
    await assert.rejects(
      () =>
        saveGeneratedImage({
          image: { b64_json: Buffer.from('hello').toString('base64') },
          outputDir: path.join(tempDir, 'out-invalid'),
          index: 0,
          total: 1,
        }),
      (error: unknown) =>
        error instanceof ImagenError && error.code === 'INVALID_RESPONSE',
    );
  });
});
