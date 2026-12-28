import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { ImagenError } from '../src/errors.js';
import {
  OpenRouterClient,
  type ImageGenerationRequest,
} from '../src/openrouter.js';
import {
  SAMPLE_ENDPOINTS,
  SAMPLE_MODELS,
  defaultMockHandler,
  sendJson,
  startMockServer,
  type MockServer,
} from './helpers.js';

describe('OpenRouterClient', () => {
  let mock: MockServer;
  let client: OpenRouterClient;

  before(async () => {
    mock = await startMockServer(defaultMockHandler);
    client = new OpenRouterClient({
      apiKey: 'test-key',
      baseUrl: mock.baseUrl,
      timeoutMs: 5000,
      modelCacheTtlMs: 60_000,
    });
  });

  after(async () => {
    await mock.close();
  });

  it('lists image models and caches the catalog', async () => {
    const first = await client.listImageModels();
    const second = await client.listImageModels();

    assert.equal(first.length, SAMPLE_MODELS.length);
    assert.equal(first[0]?.id, 'google/gemini-nano-banana-3');
    assert.equal(second, first);

    const modelRequests = mock.requests.filter(
      (request) => request.method === 'GET' && request.url === '/api/v1/images/models',
    );
    assert.equal(modelRequests.length, 1);
    assert.equal(modelRequests[0]?.headers.authorization, 'Bearer test-key');
  });

  it('fetches per-provider endpoints for a model including :free ids', async () => {
    const result = await client.getImageModelEndpoints('sourceful/riverflow-v2.7-pro');

    assert.equal(result.id, 'sourceful/riverflow-v2.7-pro');
    assert.deepEqual(result.endpoints, SAMPLE_ENDPOINTS['sourceful/riverflow-v2.7-pro']);

    const request = mock.requests.find(
      (item) => item.url === '/api/v1/images/models/sourceful/riverflow-v2.7-pro/endpoints',
    );
    assert.ok(request);

    await client.getImageModelEndpoints('recraft/recraft-v3:free');
    const freeRequest = mock.requests.find(
      (item) =>
        item.url === '/api/v1/images/models/recraft/recraft-v3%3Afree/endpoints',
    );
    assert.ok(freeRequest);
  });

  it('rejects malformed or traversal-like model ids before making a request', async () => {
    const beforeCount = mock.requests.length;
    for (const model of ['../evil', 'author/slug/extra', 'author name/slug', '/leading']) {
      await assert.rejects(
        () => client.getImageModelEndpoints(model),
        (error: unknown) =>
          error instanceof ImagenError && error.code === 'INVALID_MODEL',
      );
    }
    assert.equal(mock.requests.length, beforeCount);
  });

  it('builds the unified Images API request payload', async () => {
    const request: ImageGenerationRequest = {
      model: 'google/gemini-nano-banana-3',
      prompt: 'a red panda astronaut',
      n: 1,
      aspectRatio: '16:9',
      resolution: '2K',
      quality: 'high',
      outputFormat: 'png',
      background: 'transparent',
      outputCompression: 80,
      seed: 42,
      references: ['data:image/png;base64,AAAA'],
      provider: {
        only: ['google-ai-studio'],
        sort: 'price',
        allow_fallbacks: false,
        data_collection: 'deny',
      },
    };

    const result = await client.generateImage(request);

    const requestRecord = mock.requests.find(
      (item) => item.method === 'POST' && item.url === '/api/v1/images',
    );
    assert.ok(requestRecord);
    assert.equal(requestRecord.headers.authorization, 'Bearer test-key');
    assert.equal(requestRecord.headers['content-type'], 'application/json');
    assert.equal(requestRecord.headers['x-title'], 'imagen-mcp');

    const body = JSON.parse(requestRecord.body) as Record<string, unknown>;
    assert.deepEqual(body, {
      model: 'google/gemini-nano-banana-3',
      prompt: 'a red panda astronaut',
      n: 1,
      aspect_ratio: '16:9',
      resolution: '2K',
      quality: 'high',
      output_format: 'png',
      background: 'transparent',
      output_compression: 80,
      seed: 42,
      input_references: [
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
      ],
      provider: {
        only: ['google-ai-studio'],
        sort: 'price',
        allow_fallbacks: false,
        data_collection: 'deny',
      },
      response_format: 'b64_json',
    });

    assert.equal(result.data.length, 1);
    assert.equal(result.data[0]?.media_type, 'image/png');
    assert.equal(result.usage?.cost, 0.039);
    assert.equal(result.meta.generationId, 'gen-test-123');
    assert.equal(result.meta.providerName, 'google-ai-studio');
  });

  it('fails clearly when the API key is missing', async () => {
    const keyless = new OpenRouterClient({
      baseUrl: mock.baseUrl,
      timeoutMs: 1000,
      modelCacheTtlMs: 0,
    });
    const request: ImageGenerationRequest = {
      model: 'google/gemini-nano-banana-3',
      prompt: 'hello',
    };

    await assert.rejects(
      () => keyless.generateImage(request),
      (error: unknown) =>
        error instanceof ImagenError &&
        error.code === 'MISSING_API_KEY' &&
        /OPENROUTER_API_KEY/.test(error.message),
    );
  });

  it('maps API errors to actionable error codes', async () => {
    const errorCases: Array<[number, string, RegExp]> = [
      [401, 'UNAUTHORIZED', /OPENROUTER_API_KEY/],
      [402, 'INSUFFICIENT_CREDITS', /credits/i],
      [404, 'NOT_FOUND', /list_image_models/],
      [429, 'RATE_LIMITED', /rate limit/i],
      [500, 'UPSTREAM_ERROR', /temporarily unavailable/i],
    ];

    for (const [status, code, messagePattern] of errorCases) {
      const errorMock = await startMockServer((_req, res) => {
        sendJson(res, status, {
          error: { message: `provider said ${status}`, code: status },
        });
      });
      try {
        const errorClient = new OpenRouterClient({
          apiKey: 'test-key',
          baseUrl: errorMock.baseUrl,
          timeoutMs: 2000,
          modelCacheTtlMs: 0,
        });
        await assert.rejects(
          () =>
            errorClient.generateImage({
              model: 'google/gemini-nano-banana-3',
              prompt: 'hello',
            }),
          (error: unknown) =>
            error instanceof ImagenError &&
            error.code === code &&
            error.status === status &&
            messagePattern.test(error.message) &&
            /provider said/.test(error.message),
        );
      } finally {
        await errorMock.close();
      }
    }
  });

  it('reports timeouts distinctly from network failures', async () => {
    const slowMock = await startMockServer(async (_req, res) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      sendJson(res, 200, { data: [] });
    });
    try {
      const slowClient = new OpenRouterClient({
        apiKey: 'test-key',
        baseUrl: slowMock.baseUrl,
        timeoutMs: 50,
        modelCacheTtlMs: 0,
      });
      await assert.rejects(
        () =>
          slowClient.generateImage({
            model: 'google/gemini-nano-banana-3',
            prompt: 'hello',
          }),
        (error: unknown) =>
          error instanceof ImagenError &&
          error.code === 'TIMEOUT' &&
          /timed out after 50 ms/.test(error.message),
      );
    } finally {
      await slowMock.close();
    }
  });

  it('rejects empty or malformed generation responses', async () => {
    const badMock = await startMockServer((_req, res) => {
      sendJson(res, 200, { data: [] });
    });
    try {
      const badClient = new OpenRouterClient({
        apiKey: 'test-key',
        baseUrl: badMock.baseUrl,
        timeoutMs: 2000,
        modelCacheTtlMs: 0,
      });
      await assert.rejects(
        () =>
          badClient.generateImage({
            model: 'google/gemini-nano-banana-3',
            prompt: 'hello',
          }),
        (error: unknown) =>
          error instanceof ImagenError && error.code === 'INVALID_RESPONSE',
      );
    } finally {
      await badMock.close();
    }
  });
});
