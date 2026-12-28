import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  PNG_BYTES,
  defaultMockHandler,
  sendJson,
  startMockServer,
  type MockServer,
  type RecordedRequest,
} from './helpers.js';

const DIST_ENTRY = path.resolve(import.meta.dirname, '..', 'dist', 'index.js');

interface ServerHandle {
  client: Client;
  transport: StdioClientTransport;
}

function contentText(result: Awaited<ReturnType<Client['callTool']>>): string {
  const content = result.content as Array<{ type: string; text?: string }>;
  return content
    .filter((item) => item.type === 'text')
    .map((item) => item.text ?? '')
    .join('\n');
}

function structured<T>(result: Awaited<ReturnType<Client['callTool']>>): T {
  assert.ok(result.structuredContent, 'expected structuredContent');
  return result.structuredContent as T;
}

describe('imagen-mcp server (stdio end-to-end)', () => {
  let mock: MockServer;
  let tempDir: string;
  let outputDir: string;
  let rootsDir: string;
  let outsideDir: string;
  const handles: ServerHandle[] = [];

  async function connectServer(
    envOverrides: Record<string, string | undefined> = {},
  ): Promise<ServerHandle> {
    const env: Record<string, string> = {};
    const baseEnv: Record<string, string | undefined> = {
      HOME: tempDir,
      PATH: process.env.PATH ?? '',
      IMAGEN_MCP_ENV_FILE: '',
      OPENROUTER_API_KEY: 'test-key',
      OPENROUTER_BASE_URL: mock.baseUrl,
      IMAGEN_MCP_OUTPUT_DIR: outputDir,
      IMAGEN_MCP_REFERENCE_ROOTS: rootsDir,
      ...envOverrides,
    };
    for (const [key, value] of Object.entries(baseEnv)) {
      if (value !== undefined) env[key] = value;
    }
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [DIST_ENTRY],
      cwd: rootsDir,
      env,
      stderr: 'pipe',
    });
    const client = new Client({ name: 'imagen-mcp-test-client', version: '0.1.0' });
    await client.connect(transport);
    const handle = { client, transport };
    handles.push(handle);
    return handle;
  }

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'imagen-mcp-server-'));
    outputDir = path.join(tempDir, 'output');
    rootsDir = path.join(tempDir, 'project');
    outsideDir = path.join(tempDir, 'outside');
    await mkdir(rootsDir, { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    await writeFile(path.join(rootsDir, 'input.png'), PNG_BYTES);
    await writeFile(path.join(outsideDir, 'secret.png'), PNG_BYTES);

    mock = await startMockServer(async (request: RecordedRequest, response) => {
      const pathname = new URL(request.url, 'http://localhost').pathname;
      if (request.method === 'POST' && pathname === '/api/v1/images') {
        const body = JSON.parse(request.body) as { prompt?: string };
        if (body.prompt === 'TRIGGER_402') {
          sendJson(response, 402, {
            error: { message: 'Insufficient credits to complete this request', code: 402 },
          });
          return;
        }
      }
      defaultMockHandler(request, response);
    });
  });

  after(async () => {
    for (const handle of handles) {
      await handle.client.close().catch(() => undefined);
      await handle.transport.close().catch(() => undefined);
    }
    await mock.close();
    await rm(tempDir, { recursive: true, force: true });
  });

  it('publishes three annotated tools with stable schemas', async () => {
    const { client } = await connectServer();
    const { tools } = await client.listTools();

    assert.deepEqual(
      tools.map((tool) => tool.name).sort(),
      ['generate_image', 'get_image_model', 'list_image_models'],
    );

    const list = tools.find((tool) => tool.name === 'list_image_models');
    const inspect = tools.find((tool) => tool.name === 'get_image_model');
    const generate = tools.find((tool) => tool.name === 'generate_image');
    assert.ok(list && inspect && generate);

    assert.equal(list.annotations?.readOnlyHint, true);
    assert.equal(inspect.annotations?.readOnlyHint, true);
    assert.equal(generate.annotations?.readOnlyHint, false);
    assert.match(list.description ?? '', /OpenRouter Image API/);
    assert.match(generate.description ?? '', /OpenRouter/);
    assert.match(generate.description ?? '', /OPENROUTER_IMAGE_MODEL/);
    assert.deepEqual(generate.inputSchema.required, ['prompt']);
    assert.deepEqual(inspect.inputSchema.required, ['model']);
  });

  it('discovers and filters image models', async () => {
    const { client } = await connectServer();

    const byQuery = await client.callTool({
      name: 'list_image_models',
      arguments: { query: 'nano' },
    });
    assert.notEqual(byQuery.isError, true);
    const queryData = structured<{
      total_matching: number;
      count: number;
      models: Array<{ id: string; capabilities: { references?: { max: number } } }>;
    }>(byQuery);
    assert.equal(queryData.total_matching, 1);
    assert.equal(queryData.models[0]?.id, 'google/gemini-nano-banana-3');
    assert.equal(queryData.models[0]?.capabilities.references?.max, 14);
    assert.match(contentText(byQuery), /google\/gemini-nano-banana-3/);

    const free = await client.callTool({
      name: 'list_image_models',
      arguments: { free_only: true },
    });
    const freeData = structured<{ models: Array<{ id: string }> }>(free);
    assert.deepEqual(
      freeData.models.map((model) => model.id),
      ['recraft/recraft-v3:free'],
    );

    const filtered = await client.callTool({
      name: 'list_image_models',
      arguments: {
        supports_reference_images: true,
        aspect_ratio: '16:9',
        output_format: 'png',
      },
    });
    const filteredData = structured<{ total_matching: number; models: Array<{ id: string }> }>(filtered);
    assert.equal(filteredData.total_matching, 2);
    assert.deepEqual(
      filteredData.models.map((model) => model.id).sort(),
      ['google/gemini-nano-banana-3', 'sourceful/riverflow-v2.7-pro'],
    );

    const limited = await client.callTool({
      name: 'list_image_models',
      arguments: { limit: 1 },
    });
    const limitedData = structured<{ total_matching: number; count: number }>(limited);
    assert.equal(limitedData.total_matching, 4);
    assert.equal(limitedData.count, 1);
  });

  it('inspects model endpoints, pricing, and availability', async () => {
    const { client } = await connectServer();

    const availableResult = await client.callTool({
      name: 'get_image_model',
      arguments: { model: 'sourceful/riverflow-v2.7-pro' },
    });
    assert.notEqual(availableResult.isError, true);
    const available = structured<{
      id: string;
      available: boolean;
      warning?: string;
      endpoints: Array<{
        provider_slug: string;
        pricing: Array<{ cost_usd: number; variant?: string }>;
      }>;
    }>(availableResult);
    assert.equal(available.id, 'sourceful/riverflow-v2.7-pro');
    assert.equal(available.available, true);
    assert.equal(available.warning, undefined);
    assert.equal(available.endpoints.length, 1);
    assert.equal(available.endpoints[0]?.provider_slug, 'sourceful');
    assert.equal(available.endpoints[0]?.pricing.length, 2);
    assert.match(contentText(availableResult), /sourceful/);
    assert.match(contentText(availableResult), /0\.0500/);

    const unavailableResult = await client.callTool({
      name: 'get_image_model',
      arguments: { model: 'meta/muse-image' },
    });
    const unavailable = structured<{ available: boolean; warning: string; endpoints: unknown[] }>(
      unavailableResult,
    );
    assert.equal(unavailable.available, false);
    assert.equal(unavailable.endpoints.length, 0);
    assert.match(unavailable.warning, /No serving provider endpoints/);
    assert.match(contentText(unavailableResult), /No serving provider endpoints/);

    const unknown = await client.callTool({
      name: 'get_image_model',
      arguments: { model: 'meta/does-not-exist' },
    });
    assert.equal(unknown.isError, true);
    assert.match(contentText(unknown), /meta\/does-not-exist/);
    assert.match(contentText(unknown), /list_image_models/);
  });

  it('generates images with local references and returns saved file paths', async () => {
    const { client } = await connectServer();
    const beforePosts = mock.requests.filter((request) => request.method === 'POST').length;

    const result = await client.callTool({
      name: 'generate_image',
      arguments: {
        model: 'google/gemini-nano-banana-3',
        prompt: 'a red panda astronaut floating in space',
        aspect_ratio: '16:9',
        resolution: '2K',
        references: ['input.png'],
        filename_prefix: 'hero',
      },
    });
    assert.notEqual(result.isError, true);
    const data = structured<{
      model: string;
      provider: string;
      generation_id: string;
      usage: { cost: number };
      images: Array<{ path: string; media_type: string; bytes: number }>;
    }>(result);

    assert.equal(data.model, 'google/gemini-nano-banana-3');
    assert.equal(data.provider, 'google-ai-studio');
    assert.equal(data.generation_id, 'gen-test-123');
    assert.equal(data.usage.cost, 0.039);
    assert.equal(data.images.length, 1);
    const image = data.images[0];
    assert.ok(image);
    assert.equal(path.basename(image.path), 'hero.png');
    assert.equal(path.isAbsolute(image.path), true);
    assert.equal(image.media_type, 'image/png');
    assert.equal(image.bytes, PNG_BYTES.length);
    await access(image.path);
    assert.deepEqual(await readFile(image.path), PNG_BYTES);
    assert.match(contentText(result), new RegExp(image.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

    const posts = mock.requests.filter((request) => request.method === 'POST');
    assert.equal(posts.length, beforePosts + 1);
    const body = JSON.parse(posts.at(-1)?.body ?? '{}') as {
      model: string;
      prompt: string;
      aspect_ratio: string;
      resolution: string;
      response_format: string;
      input_references: Array<{ type: string; image_url: { url: string } }>;
    };
    assert.equal(body.model, 'google/gemini-nano-banana-3');
    assert.equal(body.prompt, 'a red panda astronaut floating in space');
    assert.equal(body.aspect_ratio, '16:9');
    assert.equal(body.resolution, '2K');
    assert.equal(body.response_format, 'b64_json');
    assert.equal(
      body.input_references[0]?.image_url.url,
      `data:image/png;base64,${PNG_BYTES.toString('base64')}`,
    );
  });

  it('saves multiple requested images with indexed filenames', async () => {
    const { client } = await connectServer();
    const result = await client.callTool({
      name: 'generate_image',
      arguments: {
        model: 'google/gemini-nano-banana-3',
        prompt: 'two cats',
        n: 2,
        filename_prefix: 'pair',
      },
    });
    assert.notEqual(result.isError, true);
    const data = structured<{ images: Array<{ path: string }> }>(result);
    assert.deepEqual(
      data.images.map((item) => path.basename(item.path)),
      ['pair-1.png', 'pair-2.png'],
    );
  });

  it('uses OPENROUTER_IMAGE_MODEL when model is omitted', async () => {
    const { client } = await connectServer({
      OPENROUTER_IMAGE_MODEL: 'sourceful/riverflow-v2.7-pro',
    });
    const result = await client.callTool({
      name: 'generate_image',
      arguments: { prompt: 'default model image', filename_prefix: 'default-model' },
    });
    assert.notEqual(result.isError, true);
    const data = structured<{ model: string; images: Array<{ path: string }> }>(result);
    assert.equal(data.model, 'sourceful/riverflow-v2.7-pro');
    assert.equal(path.basename(data.images[0]?.path ?? ''), 'default-model.png');
  });

  it('returns actionable errors for missing model, missing key, bad refs, and upstream failures', async () => {
    const { client } = await connectServer();

    const missingModel = await client.callTool({
      name: 'generate_image',
      arguments: { prompt: 'no model supplied' },
    });
    assert.equal(missingModel.isError, true);
    assert.match(contentText(missingModel), /list_image_models/);
    assert.match(contentText(missingModel), /OPENROUTER_IMAGE_MODEL/);

    const postsBeforeBadRef = mock.requests.filter((request) => request.method === 'POST').length;
    const badReference = await client.callTool({
      name: 'generate_image',
      arguments: {
        model: 'google/gemini-nano-banana-3',
        prompt: 'bad reference',
        references: ['../outside/secret.png'],
      },
    });
    assert.equal(badReference.isError, true);
    assert.match(contentText(badReference), /allowed reference/i);
    assert.equal(
      mock.requests.filter((request) => request.method === 'POST').length,
      postsBeforeBadRef,
    );

    const upstreamError = await client.callTool({
      name: 'generate_image',
      arguments: {
        model: 'google/gemini-nano-banana-3',
        prompt: 'TRIGGER_402',
      },
    });
    assert.equal(upstreamError.isError, true);
    assert.match(contentText(upstreamError), /Insufficient credits/i);

    const keyless = await connectServer({ OPENROUTER_API_KEY: undefined });
    const listResult = await keyless.client.callTool({
      name: 'list_image_models',
      arguments: { limit: 1 },
    });
    assert.notEqual(listResult.isError, true);

    const postsBeforeKeyless = mock.requests.filter((request) => request.method === 'POST').length;
    const keylessGenerate = await keyless.client.callTool({
      name: 'generate_image',
      arguments: { model: 'google/gemini-nano-banana-3', prompt: 'no key' },
    });
    assert.equal(keylessGenerate.isError, true);
    assert.match(contentText(keylessGenerate), /OPENROUTER_API_KEY/);
    assert.equal(
      mock.requests.filter((request) => request.method === 'POST').length,
      postsBeforeKeyless,
    );
  });

  it('loads the API key from an env file when the process env value is empty', async () => {
    const envFile = path.join(tempDir, 'imagen-mcp.env');
    await writeFile(envFile, 'OPENROUTER_API_KEY=file-only-key\n');
    const { client } = await connectServer({
      IMAGEN_MCP_ENV_FILE: envFile,
      OPENROUTER_API_KEY: '',
    });

    const result = await client.callTool({
      name: 'generate_image',
      arguments: {
        model: 'google/gemini-nano-banana-3',
        prompt: 'key from env file',
        filename_prefix: 'env-file',
      },
    });

    assert.notEqual(result.isError, true);
    const posts = mock.requests.filter((request) => request.method === 'POST');
    assert.equal(posts.at(-1)?.headers.authorization, 'Bearer file-only-key');
  });
});
