import { ImagenError, errorMessage } from './errors.js';
import { assertValidModelId, encodeModelIdPath } from './model-id.js';

export type Quality = 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type OutputFormat = 'png' | 'jpeg' | 'webp' | 'svg' | 'gif';
export type Background = 'auto' | 'transparent' | 'opaque';

export interface ProviderRouting {
  only?: string[];
  order?: string[];
  ignore?: string[];
  sort?: 'price' | 'throughput' | 'latency';
  allow_fallbacks?: boolean;
  zdr?: boolean;
  data_collection?: 'allow' | 'deny';
  options?: Record<string, Record<string, unknown>>;
}

export interface ImageGenerationRequest {
  model: string;
  prompt: string;
  n?: number;
  aspectRatio?: string;
  resolution?: string;
  size?: string;
  quality?: Quality;
  outputFormat?: OutputFormat;
  background?: Background;
  outputCompression?: number;
  seed?: number;
  references?: string[];
  provider?: ProviderRouting;
}

export interface CapabilityDescriptor {
  type?: string;
  values?: string[];
  min?: number;
  max?: number;
  [key: string]: unknown;
}

export interface ImageModel {
  id: string;
  name?: string;
  description?: string;
  created?: number;
  architecture?: {
    input_modalities?: string[];
    output_modalities?: string[];
  };
  supported_parameters?: Record<string, CapabilityDescriptor>;
  supports_streaming?: boolean;
  input_modalities?: unknown[];
  output_modalities?: unknown[];
  endpoints?: string;
  [key: string]: unknown;
}

export interface PricingLine {
  billable?: string;
  unit?: string;
  cost_usd?: number;
  variant?: string;
  [key: string]: unknown;
}

export interface ImageModelEndpoint {
  provider_name?: string;
  provider_slug?: string;
  provider_tag?: string | null;
  supported_parameters?: Record<string, CapabilityDescriptor>;
  allowed_passthrough_parameters?: string[];
  supports_streaming?: boolean;
  pricing?: PricingLine[];
  [key: string]: unknown;
}

export interface EndpointsResponse {
  id: string;
  endpoints: ImageModelEndpoint[];
}

export interface GeneratedImageData {
  b64_json?: string;
  url?: string;
  media_type?: string;
  [key: string]: unknown;
}

export interface Usage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  cost?: number;
}

export interface GenerateImageResponse {
  created?: number;
  data: GeneratedImageData[];
  usage?: Usage;
  meta: {
    generationId?: string;
    providerName?: string;
  };
}

export interface OpenRouterClientOptions {
  apiKey?: string;
  baseUrl: string;
  timeoutMs?: number;
  modelCacheTtlMs?: number;
  fetchImpl?: typeof fetch;
  title?: string;
}

interface RawResponse {
  data: unknown;
  response: Response;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function compactProvider(provider: ProviderRouting): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  if (provider.only !== undefined) result.only = provider.only;
  if (provider.order !== undefined) result.order = provider.order;
  if (provider.ignore !== undefined) result.ignore = provider.ignore;
  if (provider.sort !== undefined) result.sort = provider.sort;
  if (provider.allow_fallbacks !== undefined) {
    result.allow_fallbacks = provider.allow_fallbacks;
  }
  if (provider.zdr !== undefined) result.zdr = provider.zdr;
  if (provider.data_collection !== undefined) {
    result.data_collection = provider.data_collection;
  }
  if (provider.options !== undefined) result.options = provider.options;
  return result;
}

export function buildImagePayload(
  request: ImageGenerationRequest,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    model: assertValidModelId(request.model),
    prompt: request.prompt,
    response_format: 'b64_json',
  };
  if (request.n !== undefined) payload.n = request.n;
  if (request.aspectRatio !== undefined) payload.aspect_ratio = request.aspectRatio;
  if (request.resolution !== undefined) payload.resolution = request.resolution;
  if (request.size !== undefined) payload.size = request.size;
  if (request.quality !== undefined) payload.quality = request.quality;
  if (request.outputFormat !== undefined) payload.output_format = request.outputFormat;
  if (request.background !== undefined) payload.background = request.background;
  if (request.outputCompression !== undefined) {
    payload.output_compression = request.outputCompression;
  }
  if (request.seed !== undefined) payload.seed = request.seed;
  if (request.references && request.references.length > 0) {
    payload.input_references = request.references.map((url) => ({
      type: 'image_url',
      image_url: { url },
    }));
  }
  if (request.provider) {
    const provider = compactProvider(request.provider);
    if (Object.keys(provider).length > 0) {
      payload.provider = provider;
    }
  }
  return payload;
}

function extractApiErrorMessage(text: string): string {
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecord(parsed)) {
      const error = parsed.error;
      if (typeof error === 'string' && error.trim()) {
        return error.trim().slice(0, 500);
      }
      if (isRecord(error) && typeof error.message === 'string' && error.message.trim()) {
        return error.message.trim().slice(0, 500);
      }
      if (typeof parsed.message === 'string' && parsed.message.trim()) {
        return parsed.message.trim().slice(0, 500);
      }
    }
  } catch {
    // Fall through to raw text handling.
  }
  const trimmed = text.trim();
  return trimmed ? trimmed.slice(0, 500) : 'no error details provided';
}

function mapHttpError(status: number, message: string): ImagenError {
  if (status === 400) {
    return new ImagenError(
      'BAD_REQUEST',
      `OpenRouter rejected the request (HTTP 400): ${message}. Check the model's supported parameters with get_image_model.`,
      { status },
    );
  }
  if (status === 401) {
    return new ImagenError(
      'UNAUTHORIZED',
      `OpenRouter authentication failed (HTTP 401): ${message}. Check OPENROUTER_API_KEY.`,
      { status },
    );
  }
  if (status === 402) {
    return new ImagenError(
      'INSUFFICIENT_CREDITS',
      `OpenRouter reported insufficient credits (HTTP 402): ${message}. Add credits to your OpenRouter account.`,
      { status },
    );
  }
  if (status === 403) {
    return new ImagenError(
      'FORBIDDEN',
      `OpenRouter denied the request (HTTP 403): ${message}`,
      { status },
    );
  }
  if (status === 404) {
    return new ImagenError(
      'NOT_FOUND',
      `OpenRouter could not find or route the requested resource (HTTP 404): ${message}. If this is a model availability error, call list_image_models or get_image_model to choose a model with active serving endpoints.`,
      { status },
    );
  }
  if (status === 429) {
    return new ImagenError(
      'RATE_LIMITED',
      `OpenRouter rate limited the request (HTTP 429): ${message}. Wait and retry.`,
      { status },
    );
  }
  if (status >= 500) {
    return new ImagenError(
      'UPSTREAM_ERROR',
      `OpenRouter is temporarily unavailable (HTTP ${status}): ${message}. Retry later; no automatic retry was attempted to avoid duplicate paid generations.`,
      { status },
    );
  }
  return new ImagenError(
    'HTTP_ERROR',
    `OpenRouter request failed (HTTP ${status}): ${message}`,
    { status },
  );
}

function parseUsage(value: unknown): Usage | undefined {
  if (!isRecord(value)) return undefined;
  const usage: Usage = {};
  if (typeof value.prompt_tokens === 'number') usage.prompt_tokens = value.prompt_tokens;
  if (typeof value.completion_tokens === 'number') {
    usage.completion_tokens = value.completion_tokens;
  }
  if (typeof value.total_tokens === 'number') usage.total_tokens = value.total_tokens;
  if (typeof value.cost === 'number') usage.cost = value.cost;
  return Object.keys(usage).length > 0 ? usage : undefined;
}

function validateGeneratedImages(value: unknown): GeneratedImageData[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ImagenError('INVALID_RESPONSE', 'OpenRouter returned no generated images.');
  }
  const images: GeneratedImageData[] = [];
  for (const item of value) {
    if (!isRecord(item)) {
      throw new ImagenError(
        'INVALID_RESPONSE',
        'OpenRouter returned a malformed generated image entry.',
      );
    }
    const hasB64 = typeof item.b64_json === 'string' && item.b64_json.length > 0;
    const hasUrl = typeof item.url === 'string' && item.url.length > 0;
    if (!hasB64 && !hasUrl) {
      throw new ImagenError(
        'INVALID_RESPONSE',
        'OpenRouter returned an image entry without url or b64_json data.',
      );
    }
    images.push(item as GeneratedImageData);
  }
  return images;
}

function isTimeoutError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'TimeoutError' || error.name === 'AbortError')
  );
}

export class OpenRouterClient {
  private readonly apiKey: string | undefined;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly modelCacheTtlMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly title: string;
  private modelsCache: { data: ImageModel[]; expiresAt: number } | undefined;

  constructor(options: OpenRouterClientOptions) {
    this.apiKey = options.apiKey;
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 300_000;
    this.modelCacheTtlMs = options.modelCacheTtlMs ?? 300_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.title = options.title ?? 'imagen-mcp';
  }

  async listImageModels(): Promise<ImageModel[]> {
    if (this.modelsCache && Date.now() < this.modelsCache.expiresAt) {
      return this.modelsCache.data;
    }
    const { data } = await this.request('GET', '/images/models');
    if (!isRecord(data) || !Array.isArray(data.data)) {
      throw new ImagenError(
        'INVALID_RESPONSE',
        'OpenRouter returned an unexpected image models catalog response.',
      );
    }
    const models = data.data.filter(
      (item): item is ImageModel => isRecord(item) && typeof item.id === 'string',
    );
    if (this.modelCacheTtlMs > 0) {
      this.modelsCache = {
        data: models,
        expiresAt: Date.now() + this.modelCacheTtlMs,
      };
    }
    return models;
  }

  async getImageModelEndpoints(modelId: string): Promise<EndpointsResponse> {
    const encoded = encodeModelIdPath(modelId);
    const { data } = await this.request(
      'GET',
      `/images/models/${encoded}/endpoints`,
    );
    if (!isRecord(data) || !Array.isArray(data.endpoints)) {
      throw new ImagenError(
        'INVALID_RESPONSE',
        `OpenRouter returned an unexpected endpoint response for "${modelId}".`,
      );
    }
    return {
      id: typeof data.id === 'string' ? data.id : modelId,
      endpoints: data.endpoints.filter(isRecord) as ImageModelEndpoint[],
    };
  }

  async generateImage(
    request: ImageGenerationRequest,
  ): Promise<GenerateImageResponse> {
    if (!this.apiKey) {
      throw new ImagenError(
        'MISSING_API_KEY',
        'OPENROUTER_API_KEY is not set. Add it to the MCP server environment (never paste it into chat).',
      );
    }
    const payload = buildImagePayload(request);
    const { data, response } = await this.request('POST', '/images', payload);
    if (!isRecord(data)) {
      throw new ImagenError(
        'INVALID_RESPONSE',
        'OpenRouter returned an unexpected image generation response.',
      );
    }
    const images = validateGeneratedImages(data.data);
    const usage = parseUsage(data.usage);
    const generationId = response.headers.get('x-generation-id') ?? undefined;
    const providerName = response.headers.get('x-provider-name') ?? undefined;

    return {
      ...(typeof data.created === 'number' ? { created: data.created } : {}),
      data: images,
      ...(usage ? { usage } : {}),
      meta: {
        ...(generationId ? { generationId } : {}),
        ...(providerName ? { providerName } : {}),
      },
    };
  }

  private async request(
    method: 'GET' | 'POST',
    pathname: string,
    body?: Record<string, unknown>,
  ): Promise<RawResponse> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-Title': this.title,
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${pathname}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      if (isTimeoutError(error)) {
        throw new ImagenError(
          'TIMEOUT',
          `OpenRouter request timed out after ${this.timeoutMs} ms. Increase IMAGEN_MCP_TIMEOUT_MS or choose a faster model.`,
          { cause: error },
        );
      }
      throw new ImagenError(
        'NETWORK_ERROR',
        `Could not reach OpenRouter: ${errorMessage(error)}`,
        { cause: error },
      );
    }

    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      throw new ImagenError(
        'NETWORK_ERROR',
        `Failed to read the OpenRouter response: ${errorMessage(error)}`,
        { cause: error },
      );
    }

    if (!response.ok) {
      throw mapHttpError(response.status, extractApiErrorMessage(text));
    }

    if (!text.trim()) {
      throw new ImagenError(
        'INVALID_RESPONSE',
        'OpenRouter returned an empty response body.',
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new ImagenError(
        'INVALID_RESPONSE',
        'OpenRouter returned a response that was not valid JSON.',
      );
    }
    return { data: parsed, response };
  }
}
