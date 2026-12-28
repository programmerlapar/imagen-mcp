import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  DEFAULT_ENV_FILE,
  loadProjectEnvFile,
  parseEnvFile,
  resolveEnvFilePath,
} from '../src/env.js';

describe('project env file support', () => {
  let tempDir: string;

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'imagen-mcp-env-'));
  });

  after(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('parses comments, export prefixes, quotes, and inline comments', () => {
    const content = [
      '# local secrets',
      '',
      'OPENROUTER_API_KEY=plain',
      'export OPENROUTER_IMAGE_MODEL=google/gemini-nano-banana-3',
      'IMAGEN_MCP_OUTPUT_DIR = "~/images with spaces" # trailing comment',
      "QUOTED_SINGLE='literal # hash'",
      'DOUBLE_QUOTED="value with \\"quotes\\" and # hash"',
      'INLINE_HASH=abc # comment',
      'URL_WITH_HASH=https://example.test/path#frag',
      'INVALID LINE WITHOUT EQUALS',
      '1BAD=ignored',
      'EMPTY=',
      'EQUALS=a=b=c',
    ].join('\r\n');

    assert.deepEqual(parseEnvFile(content), {
      OPENROUTER_API_KEY: 'plain',
      OPENROUTER_IMAGE_MODEL: 'google/gemini-nano-banana-3',
      IMAGEN_MCP_OUTPUT_DIR: '~/images with spaces',
      QUOTED_SINGLE: 'literal # hash',
      DOUBLE_QUOTED: 'value with "quotes" and # hash',
      INLINE_HASH: 'abc',
      URL_WITH_HASH: 'https://example.test/path#frag',
      EMPTY: '',
      EQUALS: 'a=b=c',
    });
  });

  it('loads missing and empty env values without overriding real env values', async () => {
    const envFile = path.join(tempDir, 'precedence.env');
    await writeFile(
      envFile,
      [
        'IMAGEN_MCP_ENV_ONLY=from-file',
        'IMAGEN_MCP_ENV_EMPTY=from-file',
        'IMAGEN_MCP_ENV_EXISTING=from-file',
      ].join('\n'),
    );
    const env: NodeJS.ProcessEnv = {
      IMAGEN_MCP_ENV_EXISTING: 'from-env',
      IMAGEN_MCP_ENV_EMPTY: '',
    };

    const loaded = loadProjectEnvFile({ env, envFile });

    assert.equal(loaded, envFile);
    assert.equal(env.IMAGEN_MCP_ENV_ONLY, 'from-file');
    assert.equal(env.IMAGEN_MCP_ENV_EMPTY, 'from-file');
    assert.equal(env.IMAGEN_MCP_ENV_EXISTING, 'from-env');
  });

  it('ignores a missing env file and allows disabling loading with an empty path', async () => {
    const env: NodeJS.ProcessEnv = {};
    const missing = loadProjectEnvFile({
      env,
      envFile: path.join(tempDir, 'does-not-exist.env'),
    });
    const disabled = loadProjectEnvFile({ env, envFile: '' });

    assert.equal(missing, undefined);
    assert.equal(disabled, undefined);
    assert.deepEqual(env, {});
  });

  it('resolves the default project env path and configured paths', () => {
    assert.equal(resolveEnvFilePath({}), DEFAULT_ENV_FILE);
    assert.equal(resolveEnvFilePath({ IMAGEN_MCP_ENV_FILE: '  ' }), undefined);
    assert.equal(
      resolveEnvFilePath({ IMAGEN_MCP_ENV_FILE: 'custom.env' }),
      path.join(path.dirname(DEFAULT_ENV_FILE), 'custom.env'),
    );
    assert.equal(
      resolveEnvFilePath({ IMAGEN_MCP_ENV_FILE: '/tmp/abs.env' }),
      '/tmp/abs.env',
    );
  });
});
