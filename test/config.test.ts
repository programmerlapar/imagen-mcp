import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { loadConfig } from '../src/config.js';
import { ImagenError } from '../src/errors.js';

describe('loadConfig', () => {
  it('uses safe defaults', () => {
    const config = loadConfig({}, '/work/project', '/home/tester');

    assert.equal(config.apiKey, undefined);
    assert.equal(config.baseUrl, 'https://openrouter.ai/api/v1');
    assert.equal(config.defaultModel, undefined);
    assert.equal(config.outputDir, path.join('/home/tester', 'imagen-mcp-output'));
    assert.deepEqual(config.referenceRoots, ['/work/project']);
    assert.equal(config.timeoutMs, 300_000);
    assert.equal(config.maxReferenceBytes, 25 * 1024 * 1024);
    assert.equal(config.modelCacheTtlMs, 300_000);
    assert.equal(config.cwd, '/work/project');
  });

  it('parses environment overrides including ~ expansion and delimiter lists', () => {
    const config = loadConfig(
      {
        OPENROUTER_API_KEY: '  sk-or-test  ',
        OPENROUTER_IMAGE_MODEL: ' google/gemini-nano-banana-3 ',
        OPENROUTER_BASE_URL: 'http://127.0.0.1:9999/api/v1///',
        IMAGEN_MCP_OUTPUT_DIR: '~/pictures/generated',
        IMAGEN_MCP_REFERENCE_ROOTS: `~/refs${path.delimiter}./assets${path.delimiter}`,
        IMAGEN_MCP_TIMEOUT_MS: '45000',
        IMAGEN_MCP_MAX_REFERENCE_MB: '12',
      },
      '/work/project',
      '/home/tester',
    );

    assert.equal(config.apiKey, 'sk-or-test');
    assert.equal(config.defaultModel, 'google/gemini-nano-banana-3');
    assert.equal(config.baseUrl, 'http://127.0.0.1:9999/api/v1');
    assert.equal(config.outputDir, path.join('/home/tester', 'pictures/generated'));
    assert.deepEqual(config.referenceRoots, [
      path.join('/home/tester', 'refs'),
      path.resolve('/work/project', './assets'),
    ]);
    assert.equal(config.timeoutMs, 45_000);
    assert.equal(config.maxReferenceBytes, 12 * 1024 * 1024);
  });

  it('treats empty optional values as unset', () => {
    const config = loadConfig(
      {
        OPENROUTER_API_KEY: '   ',
        OPENROUTER_IMAGE_MODEL: '',
        IMAGEN_MCP_REFERENCE_ROOTS: '',
      },
      '/work/project',
      '/home/tester',
    );
    assert.equal(config.apiKey, undefined);
    assert.equal(config.defaultModel, undefined);
    assert.deepEqual(config.referenceRoots, ['/work/project']);
  });

  it('rejects invalid numeric, URL, and model settings with CONFIG_ERROR', () => {
    const invalidCases: Array<Record<string, string>> = [
      { IMAGEN_MCP_TIMEOUT_MS: 'abc' },
      { IMAGEN_MCP_TIMEOUT_MS: '0' },
      { IMAGEN_MCP_TIMEOUT_MS: '99999999' },
      { IMAGEN_MCP_MAX_REFERENCE_MB: '-1' },
      { OPENROUTER_BASE_URL: 'not a url' },
      { OPENROUTER_BASE_URL: 'ftp://example.com/api/v1' },
      { OPENROUTER_BASE_URL: 'http://openrouter.ai/api/v1' },
      { OPENROUTER_IMAGE_MODEL: 'no-slash' },
    ];
    for (const env of invalidCases) {
      assert.throws(
        () => loadConfig(env, '/work/project', '/home/tester'),
        (error: unknown) =>
          error instanceof ImagenError && error.code === 'CONFIG_ERROR',
        `expected ${JSON.stringify(env)} to fail`,
      );
    }
  });
});
