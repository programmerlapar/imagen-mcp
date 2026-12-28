import http from 'node:http';

export interface RecordedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

export type MockHandler = (
  req: RecordedRequest,
  res: http.ServerResponse,
) => void | Promise<void>;

export interface MockServer {
  baseUrl: string;
  url: string;
  requests: RecordedRequest[];
  close: () => Promise<void>;
}

export async function startMockServer(handler: MockHandler): Promise<MockServer> {
  const requests: RecordedRequest[] = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const recorded: RecordedRequest = {
      method: req.method ?? 'GET',
      url: req.url ?? '/',
      headers: req.headers,
      body: Buffer.concat(chunks).toString('utf8'),
    };
    requests.push(recorded);
    try {
      await handler(recorded, res);
    } catch (error) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: String(error) } }));
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Mock server did not bind to a TCP port');
  }
  const url = `http://127.0.0.1:${address.port}`;
  return {
    url,
    baseUrl: `${url}/api/v1`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

export function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

export const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
]);

export const SAMPLE_MODELS = [
  {
    id: 'google/gemini-nano-banana-3',
    name: 'Google: Nano Banana 3',
    description: 'Fast image generation and editing.',
    created: 1760000000,
    architecture: { input_modalities: ['text', 'image'], output_modalities: ['image'] },
    supported_parameters: {
      resolution: { type: 'enum', values: ['1K', '2K', '4K', '8K'] },
      aspect_ratio: { type: 'enum', values: ['1:1', '16:9', '9:16'] },
      output_format: { type: 'enum', values: ['png', 'jpeg', 'webp'] },
      background: { type: 'enum', values: ['auto', 'transparent', 'opaque'] },
      n: { type: 'range', min: 1, max: 1 },
      input_references: { type: 'range', min: 0, max: 14 },
    },
    supports_streaming: false,
    input_modalities: [
      { type: 'text' },
      { type: 'image', supported_inputs: { references: { type: 'integer', min: 0, max: 14 } } },
    ],
    output_modalities: [{ type: 'image' }],
    endpoints: '/api/v1/images/models/google/gemini-nano-banana-3/endpoints',
  },
  {
    id: 'sourceful/riverflow-v2.7-pro',
    name: 'Sourceful: Riverflow V2.7 Pro',
    description: 'High-fidelity text-to-image generation.',
    created: 1760000000,
    architecture: { input_modalities: ['text', 'image'], output_modalities: ['image'] },
    supported_parameters: {
      resolution: { type: 'enum', values: ['1K', '2K', '4K'] },
      aspect_ratio: { type: 'enum', values: ['1:1', '16:9', '21:9'] },
      output_format: { type: 'enum', values: ['png', 'jpeg', 'webp'] },
      n: { type: 'range', min: 1, max: 1 },
      input_references: { type: 'range', min: 0, max: 10 },
      size: { type: 'boolean' },
    },
    supports_streaming: false,
    endpoints: '/api/v1/images/models/sourceful/riverflow-v2.7-pro/endpoints',
  },
  {
    id: 'recraft/recraft-v3:free',
    name: 'Recraft V3 (free)',
    description: 'Free vector and raster generation.',
    created: 1760000000,
    architecture: { input_modalities: ['text'], output_modalities: ['image'] },
    supported_parameters: {
      aspect_ratio: { type: 'enum', values: ['1:1'] },
      output_format: { type: 'enum', values: ['png', 'svg'] },
      n: { type: 'range', min: 1, max: 4 },
    },
    supports_streaming: false,
    input_modalities: [{ type: 'text' }],
    output_modalities: [{ type: 'image' }],
    endpoints: '/api/v1/images/models/recraft/recraft-v3:free/endpoints',
  },
  {
    id: 'meta/muse-image',
    name: 'Meta: Muse Image',
    description: 'Catalog entry without a serving endpoint.',
    supported_parameters: {
      aspect_ratio: { type: 'enum', values: ['1:1', '16:9'] },
      input_references: { type: 'range', min: 0, max: 4 },
    },
    supports_streaming: false,
    endpoints: '/api/v1/images/models/meta/muse-image/endpoints',
  },
];

export const SAMPLE_ENDPOINTS = {
  'google/gemini-nano-banana-3': [
    {
      provider_name: 'Google AI Studio',
      provider_slug: 'google-ai-studio',
      provider_tag: 'google-ai-studio',
      supported_parameters: {
        resolution: { type: 'enum', values: ['1K', '2K', '4K', '8K'] },
        input_references: { type: 'range', min: 0, max: 14 },
      },
      allowed_passthrough_parameters: [],
      supports_streaming: false,
      pricing: [{ billable: 'output_image', unit: 'image', cost_usd: 0.039 }],
    },
  ],
  'sourceful/riverflow-v2.7-pro': [
    {
      provider_name: 'Sourceful',
      provider_slug: 'sourceful',
      provider_tag: 'sourceful',
      supported_parameters: {
        resolution: { type: 'enum', values: ['1K', '2K', '4K'] },
        input_references: { type: 'range', min: 0, max: 10 },
      },
      allowed_passthrough_parameters: [],
      supports_streaming: false,
      pricing: [
        { billable: 'output_image', unit: 'image', cost_usd: 0.05 },
        { billable: 'output_image', unit: 'image', cost_usd: 0.12, variant: '4k' },
      ],
    },
  ],
  'recraft/recraft-v3:free': [],
  'meta/muse-image': [],
};

export function defaultMockHandler(req: RecordedRequest, res: http.ServerResponse): void {
  const path = new URL(req.url, 'http://localhost').pathname;

  if (req.method === 'GET' && path === '/api/v1/images/models') {
    sendJson(res, 200, { data: SAMPLE_MODELS });
    return;
  }

  const endpointMatch = path.match(/^\/api\/v1\/images\/models\/(.+)\/endpoints$/);
  if (req.method === 'GET' && endpointMatch) {
    const encodedId = endpointMatch[1] ?? '';
    const decodedId = decodeURIComponent(encodedId);
    if (decodedId === 'meta/does-not-exist') {
      sendJson(res, 404, { error: { message: 'Model not found', code: 404 } });
      return;
    }
    const endpoints =
      SAMPLE_ENDPOINTS[decodedId as keyof typeof SAMPLE_ENDPOINTS] ?? [];
    sendJson(res, 200, { id: decodedId, endpoints });
    return;
  }

  if (req.method === 'POST' && path === '/api/v1/images') {
    const body = JSON.parse(req.body) as { n?: number; model?: string };
    const count = Math.max(1, Math.min(body.n ?? 1, 2));
    const data = Array.from({ length: count }, (_, index) => ({
      b64_json: PNG_BYTES.toString('base64'),
      media_type: 'image/png',
      ...(index === 0 ? {} : {}),
    }));
    sendJson(
      res,
      200,
      {
        created: 1760000000,
        data,
        usage: { prompt_tokens: 12, completion_tokens: 34, total_tokens: 46, cost: 0.039 },
      },
      {
        'x-generation-id': 'gen-test-123',
        'x-provider-name': 'google-ai-studio',
      },
    );
    return;
  }

  sendJson(res, 404, { error: { message: `Unhandled mock route ${req.method} ${req.url}` } });
}
