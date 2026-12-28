import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { AppConfig } from './config.js';
import { ImagenError, errorMessage } from './errors.js';
import {
  loadReferenceImage,
  prepareOutputDirectory,
  resolveOutputDirectory,
  sanitizeFilenamePrefix,
  saveGeneratedImage,
  type SavedImage,
} from './files.js';
import type {
  CapabilityDescriptor,
  ImageModel,
  ImageModelEndpoint,
  OpenRouterClient,
  ProviderRouting,
} from './openrouter.js';
import { SERVER_NAME, SERVER_VERSION } from './version.js';

export interface CreateServerDeps {
  config: AppConfig;
  client: OpenRouterClient;
}

const referencesSchema = z.object({
  min: z.number(),
  max: z.number(),
});

const capabilitiesSchema = z.object({
  references: referencesSchema.optional(),
  max_n: z.number().optional(),
  aspect_ratios: z.array(z.string()).optional(),
  resolutions: z.array(z.string()).optional(),
  output_formats: z.array(z.string()).optional(),
  supports_size: z.boolean(),
  supports_seed: z.boolean(),
  supports_quality: z.boolean(),
  supports_background: z.boolean(),
  supports_input_images: z.boolean(),
});

const modelSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  supports_streaming: z.boolean().optional(),
  capabilities: capabilitiesSchema,
});

type ModelSummary = z.infer<typeof modelSummarySchema>;

const pricingSchema = z.object({
  billable: z.string(),
  unit: z.string(),
  cost_usd: z.number(),
  variant: z.string().optional(),
});

const endpointSchema = z.object({
  provider_slug: z.string(),
  provider_name: z.string().optional(),
  provider_tag: z.string().nullable().optional(),
  supports_streaming: z.boolean().optional(),
  pricing: z.array(pricingSchema),
  supported_parameters: z.record(z.string(), z.unknown()).optional(),
  allowed_passthrough_parameters: z.array(z.string()).optional(),
});

type EndpointSummary = z.infer<typeof endpointSchema>;

const usageSchema = z.object({
  prompt_tokens: z.number().optional(),
  completion_tokens: z.number().optional(),
  total_tokens: z.number().optional(),
  cost: z.number().optional(),
});

const generatedImageSchema = z.object({
  path: z.string(),
  media_type: z.string(),
  bytes: z.number(),
});

const listModelsOutputSchema = z.object({
  total_matching: z.number(),
  count: z.number(),
  models: z.array(modelSummarySchema),
});

const getModelOutputSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  available: z.boolean(),
  warning: z.string().optional(),
  capabilities: capabilitiesSchema,
  endpoints: z.array(endpointSchema),
});

const generateImageOutputSchema = z.object({
  model: z.string(),
  provider: z.string().optional(),
  generation_id: z.string().optional(),
  usage: usageSchema.optional(),
  images: z.array(generatedImageSchema),
});

const providerRoutingSchema = z
  .object({
    only: z.array(z.string().trim().min(1).max(128)).max(20).optional(),
    order: z.array(z.string().trim().min(1).max(128)).max(20).optional(),
    ignore: z.array(z.string().trim().min(1).max(128)).max(20).optional(),
    sort: z.enum(['price', 'throughput', 'latency']).optional(),
    allow_fallbacks: z.boolean().optional(),
    zdr: z.boolean().optional(),
    data_collection: z.enum(['allow', 'deny']).optional(),
    options: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
  })
  .optional();

const listModelsInputShape = {
  query: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe('Case-insensitive text matched against model id, name, and description.'),
  free_only: z
    .boolean()
    .optional()
    .describe('Only return free image model variants (ids ending in :free).'),
  supports_reference_images: z
    .boolean()
    .optional()
    .describe('Filter models that accept or do not accept reference images.'),
  aspect_ratio: z
    .string()
    .trim()
    .min(1)
    .max(16)
    .optional()
    .describe('Only return models whose declared aspect_ratio values include this ratio (for example "16:9" or "auto").'),
  output_format: z
    .enum(['png', 'jpeg', 'webp', 'svg', 'gif'])
    .optional()
    .describe('Only return models that declare support for this output format.'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('Maximum number of models to return (default 25).'),
};

const generateImageInputShape = {
  prompt: z
    .string()
    .trim()
    .min(1)
    .max(20_000)
    .describe('Text description of the image to generate or edit.'),
  model: z
    .string()
    .trim()
    .min(3)
    .max(200)
    .optional()
    .describe('OpenRouter image model id from list_image_models (for example "google/gemini-nano-banana-3"). Falls back to OPENROUTER_IMAGE_MODEL when omitted.'),
  n: z
    .number()
    .int()
    .min(1)
    .max(10)
    .optional()
    .describe('Number of images to request (1-10; provider support varies).'),
  aspect_ratio: z
    .string()
    .trim()
    .regex(/^(auto|\d{1,3}(?:\.\d{1,2})?:\d{1,3}(?:\.\d{1,2})?)$/)
    .optional()
    .describe('Aspect ratio such as "1:1", "16:9", "9:16", or "auto".'),
  resolution: z
    .string()
    .trim()
    .regex(/^\d+(?:\.\d+)?K?$/i)
    .optional()
    .describe('Resolution tier such as "1K", "2K", "4K", or "512"/"768" where supported.'),
  size: z
    .string()
    .trim()
    .regex(/^(?:\d+(?:\.\d+)?K|\d{2,5}x\d{2,5})$/i)
    .optional()
    .describe('Size shorthand: a tier such as "2K" or explicit pixels such as "2048x2048". Do not combine explicit pixels with a conflicting resolution/aspect_ratio.'),
  quality: z
    .enum(['auto', 'low', 'medium', 'high', 'xhigh', 'max'])
    .optional()
    .describe('Quality level for models that support it.'),
  output_format: z
    .enum(['png', 'jpeg', 'webp', 'svg', 'gif'])
    .optional()
    .describe('Requested output format (svg/gif are model-dependent).'),
  background: z
    .enum(['auto', 'transparent', 'opaque'])
    .optional()
    .describe('Background treatment; transparent requires an alpha-capable output format such as png or webp.'),
  output_compression: z
    .number()
    .int()
    .min(0)
    .max(100)
    .optional()
    .describe('Compression amount for webp/jpeg output (0-100).'),
  seed: z
    .number()
    .int()
    .min(0)
    .max(2_147_483_647)
    .optional()
    .describe('Optional seed for models that support deterministic sampling.'),
  references: z
    .array(z.string().trim().min(1).max(4096))
    .max(16)
    .optional()
    .describe('Reference images for editing or guidance: local file paths under allowed reference roots, or http(s) URLs. Local files are uploaded to OpenRouter as data URLs.'),
  provider: providerRoutingSchema.describe(
    'Optional OpenRouter provider routing (only/order/ignore/sort/allow_fallbacks/zdr/data_collection/options).',
  ),
  output_dir: z
    .string()
    .trim()
    .min(1)
    .max(1024)
    .optional()
    .describe('Directory for saved images. Relative paths resolve against the MCP server working directory.'),
  filename_prefix: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe('Optional filename prefix (letters, numbers, dots, dashes, underscores). Multiple images get -1, -2 suffixes; collisions get -2, -3.'),
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getRange(
  descriptor: CapabilityDescriptor | undefined,
): { min: number; max: number } | undefined {
  if (!descriptor) return undefined;
  if (typeof descriptor.min === 'number' && typeof descriptor.max === 'number') {
    return { min: descriptor.min, max: descriptor.max };
  }
  return undefined;
}

function getEnumValues(
  descriptor: CapabilityDescriptor | undefined,
): string[] | undefined {
  if (!descriptor || !Array.isArray(descriptor.values)) return undefined;
  const values = descriptor.values.filter(
    (value): value is string => typeof value === 'string',
  );
  return values.length > 0 ? values : undefined;
}

function getReferencesCapability(
  model: ImageModel,
): { min: number; max: number } | undefined {
  const fromParameters = getRange(model.supported_parameters?.input_references);
  if (fromParameters) return fromParameters;
  const modalities = Array.isArray(model.input_modalities)
    ? model.input_modalities
    : [];
  for (const modality of modalities) {
    if (!isRecord(modality) || modality.type !== 'image') continue;
    const supported = modality.supported_inputs;
    if (!isRecord(supported)) continue;
    const references = supported.references;
    if (isRecord(references)) {
      const min = typeof references.min === 'number' ? references.min : 0;
      const max = typeof references.max === 'number' ? references.max : undefined;
      if (max !== undefined) return { min, max };
    }
  }
  return undefined;
}

export function summarizeModel(model: ImageModel): ModelSummary {
  const parameters = model.supported_parameters ?? {};
  const references = getReferencesCapability(model);
  const maxN = getRange(parameters.n)?.max;
  const aspectRatios = getEnumValues(parameters.aspect_ratio);
  const resolutions = getEnumValues(parameters.resolution);
  const outputFormats = getEnumValues(parameters.output_format);
  const inputImages =
    references !== undefined ||
    (Array.isArray(model.input_modalities) &&
      model.input_modalities.some(
        (modality) => isRecord(modality) && modality.type === 'image',
      )) ||
    (Array.isArray(model.architecture?.input_modalities) &&
      model.architecture.input_modalities.includes('image'));

  const description =
    typeof model.description === 'string' && model.description.trim().length > 0
      ? model.description.trim()
      : undefined;

  return {
    id: model.id,
    name:
      typeof model.name === 'string' && model.name.trim().length > 0
        ? model.name.trim()
        : model.id,
    ...(description ? { description } : {}),
    ...(typeof model.supports_streaming === 'boolean'
      ? { supports_streaming: model.supports_streaming }
      : {}),
    capabilities: {
      ...(references ? { references } : {}),
      ...(maxN !== undefined ? { max_n: maxN } : {}),
      ...(aspectRatios ? { aspect_ratios: aspectRatios } : {}),
      ...(resolutions ? { resolutions } : {}),
      ...(outputFormats ? { output_formats: outputFormats } : {}),
      supports_size: parameters.size !== undefined,
      supports_seed: parameters.seed !== undefined,
      supports_quality: parameters.quality !== undefined,
      supports_background: parameters.background !== undefined,
      supports_input_images: inputImages,
    },
  };
}

function previewList(values: string[], maxItems = 4): string {
  if (values.length <= maxItems) return values.join(', ');
  const shown = values.slice(0, maxItems).join(', ');
  return `${shown}, +${values.length - maxItems} more`;
}

function formatCapabilities(capabilities: ModelSummary['capabilities']): string {
  const parts: string[] = [];
  if (capabilities.references) {
    parts.push(`input refs ${capabilities.references.min}-${capabilities.references.max}`);
  } else {
    parts.push('no input refs');
  }
  if (capabilities.max_n !== undefined) parts.push(`max n ${capabilities.max_n}`);
  if (capabilities.aspect_ratios) {
    parts.push(`aspect ${previewList(capabilities.aspect_ratios)}`);
  }
  if (capabilities.resolutions) {
    parts.push(`resolution ${previewList(capabilities.resolutions)}`);
  }
  if (capabilities.output_formats) {
    parts.push(`formats ${previewList(capabilities.output_formats)}`);
  }
  const flags: string[] = [];
  if (capabilities.supports_size) flags.push('size');
  if (capabilities.supports_seed) flags.push('seed');
  if (capabilities.supports_quality) flags.push('quality');
  if (capabilities.supports_background) flags.push('background');
  if (flags.length > 0) parts.push(`options ${flags.join(', ')}`);
  return parts.join('; ');
}

function truncate(text: string, maxLength: number): string {
  return text.length <= maxLength ? text : `${text.slice(0, maxLength - 1)}…`;
}

function formatModelSummary(summary: ModelSummary): string {
  const lines = [`- ${summary.id} — ${summary.name}`];
  if (summary.description) {
    lines.push(`  ${truncate(summary.description, 200)}`);
  }
  lines.push(`  capabilities: ${formatCapabilities(summary.capabilities)}`);
  return lines.join('\n');
}

function summarizeEndpoint(endpoint: ImageModelEndpoint): EndpointSummary {
  const providerName =
    typeof endpoint.provider_name === 'string' && endpoint.provider_name.trim()
      ? endpoint.provider_name.trim()
      : undefined;
  const providerSlug =
    typeof endpoint.provider_slug === 'string' && endpoint.provider_slug.trim()
      ? endpoint.provider_slug.trim()
      : (providerName ?? 'unknown');

  const pricing: EndpointSummary['pricing'] = [];
  if (Array.isArray(endpoint.pricing)) {
    for (const line of endpoint.pricing) {
      if (!isRecord(line)) continue;
      if (typeof line.cost_usd !== 'number') continue;
      pricing.push({
        billable: typeof line.billable === 'string' ? line.billable : 'unknown',
        unit: typeof line.unit === 'string' ? line.unit : 'unit',
        cost_usd: line.cost_usd,
        ...(typeof line.variant === 'string' ? { variant: line.variant } : {}),
      });
    }
  }

  const supportedParameters = isRecord(endpoint.supported_parameters)
    ? (endpoint.supported_parameters as Record<string, unknown>)
    : undefined;
  const allowedPassthrough = Array.isArray(endpoint.allowed_passthrough_parameters)
    ? endpoint.allowed_passthrough_parameters.filter(
        (value): value is string => typeof value === 'string',
      )
    : undefined;

  return {
    provider_slug: providerSlug,
    ...(providerName ? { provider_name: providerName } : {}),
    ...(endpoint.provider_tag === null
      ? { provider_tag: null }
      : typeof endpoint.provider_tag === 'string'
        ? { provider_tag: endpoint.provider_tag }
        : {}),
    ...(typeof endpoint.supports_streaming === 'boolean'
      ? { supports_streaming: endpoint.supports_streaming }
      : {}),
    pricing,
    ...(supportedParameters ? { supported_parameters: supportedParameters } : {}),
    ...(allowedPassthrough && allowedPassthrough.length > 0
      ? { allowed_passthrough_parameters: allowedPassthrough }
      : {}),
  };
}

function formatPricing(pricing: EndpointSummary['pricing']): string {
  if (pricing.length === 0) return 'pricing not reported';
  return pricing
    .map(
      (line) =>
        `$${line.cost_usd.toFixed(4)} / ${line.billable} (${line.unit}${line.variant ? `, ${line.variant}` : ''})`,
    )
    .join('; ');
}

function formatEndpointSummary(endpoint: EndpointSummary): string {
  const label = endpoint.provider_name
    ? `${endpoint.provider_slug} (${endpoint.provider_name})`
    : endpoint.provider_slug;
  const lines = [`- ${label}: ${formatPricing(endpoint.pricing)}`];
  const parameterKeys = endpoint.supported_parameters
    ? Object.keys(endpoint.supported_parameters)
    : [];
  if (parameterKeys.length > 0) {
    lines.push(`  parameters: ${parameterKeys.join(', ')}`);
  }
  if (endpoint.allowed_passthrough_parameters?.length) {
    lines.push(
      `  provider options: ${endpoint.allowed_passthrough_parameters.join(', ')}`,
    );
  }
  return lines.join('\n');
}

function formatSavedImage(image: SavedImage): string {
  return `- ${image.path} (${image.media_type}, ${image.bytes} bytes)`;
}

function toToolError(error: unknown): {
  isError: true;
  content: Array<{ type: 'text'; text: string }>;
} {
  if (error instanceof ImagenError) {
    return { isError: true, content: [{ type: 'text', text: error.message }] };
  }
  console.error('[imagen-mcp] unexpected error:', error);
  return {
    isError: true,
    content: [{ type: 'text', text: `Unexpected error: ${errorMessage(error)}` }],
  };
}

export function createImagenServer(deps: CreateServerDeps): McpServer {
  const { config, client } = deps;
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  server.registerTool(
    'list_image_models',
    {
      title: 'List OpenRouter image models',
      description:
        "Discover image generation and editing models available through the OpenRouter Image API, with declared capabilities such as reference-image support, resolutions, aspect ratios, and output formats. Use this before generate_image when the user has not named a model or when you need to find a model by capability. Free variants have ids ending in :free. This read-only call does not spend credits.",
      inputSchema: listModelsInputShape,
      outputSchema: listModelsOutputSchema,
      annotations: {
        title: 'List OpenRouter image models',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        const models = await client.listImageModels();
        const query = args.query?.toLowerCase();
        let summaries = models.map(summarizeModel);

        if (args.free_only) {
          summaries = summaries.filter((model) => model.id.endsWith(':free'));
        }
        if (query) {
          summaries = summaries.filter((model) =>
            `${model.id} ${model.name} ${model.description ?? ''}`
              .toLowerCase()
              .includes(query),
          );
        }
        if (args.supports_reference_images !== undefined) {
          summaries = summaries.filter((model) => {
            const hasReferences = (model.capabilities.references?.max ?? 0) > 0;
            return args.supports_reference_images ? hasReferences : !hasReferences;
          });
        }
        if (args.aspect_ratio) {
          summaries = summaries.filter((model) =>
            model.capabilities.aspect_ratios?.includes(args.aspect_ratio ?? ''),
          );
        }
        if (args.output_format) {
          summaries = summaries.filter((model) =>
            model.capabilities.output_formats?.includes(args.output_format ?? ''),
          );
        }

        const totalMatching = summaries.length;
        const limit = args.limit ?? 25;
        const shown = summaries.slice(0, limit);
        const data = {
          total_matching: totalMatching,
          count: shown.length,
          models: shown,
        };

        const lines: string[] = [];
        if (shown.length === 0) {
          lines.push(
            'No OpenRouter image models matched the requested filters. Try a broader query or remove a filter.',
          );
        } else {
          lines.push(
            `Found ${totalMatching} matching image model${totalMatching === 1 ? '' : 's'} (showing ${shown.length}):`,
          );
          lines.push(shown.map(formatModelSummary).join('\n'));
          lines.push(
            'Use get_image_model with a model id to inspect serving providers and per-image pricing before spending credits. Free model ids end with :free.',
          );
        }

        return {
          content: [{ type: 'text', text: lines.join('\n\n') }],
          structuredContent: data,
        };
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  server.registerTool(
    'get_image_model',
    {
      title: 'Inspect an OpenRouter image model',
      description:
        'Inspect one OpenRouter image model: declared capabilities, serving provider endpoints, per-image pricing, and whether the model currently has any active endpoint. Use this before generate_image to verify availability and estimate cost. This read-only call does not spend credits; an empty endpoint list means generation will likely fail.',
      inputSchema: {
        model: z
          .string()
          .trim()
          .min(3)
          .max(200)
          .describe('OpenRouter image model id from list_image_models.'),
      },
      outputSchema: getModelOutputSchema,
      annotations: {
        title: 'Inspect an OpenRouter image model',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        const models = await client.listImageModels();
        const model = models.find((item) => item.id === args.model);
        if (!model) {
          throw new ImagenError(
            'MODEL_NOT_FOUND',
            `Unknown image model "${args.model}". Call list_image_models to see available OpenRouter image models.`,
          );
        }
        const summary = summarizeModel(model);
        const endpointsResponse = await client.getImageModelEndpoints(args.model);
        const endpoints = endpointsResponse.endpoints.map(summarizeEndpoint);
        const available = endpoints.length > 0;
        const warning = available
          ? undefined
          : 'No serving provider endpoints are currently published for this model; generation will likely fail. Choose another model from list_image_models.';

        const data = {
          id: summary.id,
          name: summary.name,
          ...(summary.description ? { description: summary.description } : {}),
          available,
          ...(warning ? { warning } : {}),
          capabilities: summary.capabilities,
          endpoints,
        };

        const lines: string[] = [
          `Model: ${data.id} — ${data.name}`,
          ...(data.description ? [`Description: ${data.description}`] : []),
          `Availability: ${available ? `available (${endpoints.length} endpoint${endpoints.length === 1 ? '' : 's'})` : 'unavailable (no serving endpoints)'}`,
          `Capabilities: ${formatCapabilities(data.capabilities)}`,
        ];
        if (available) {
          lines.push('Endpoints:', endpoints.map(formatEndpointSummary).join('\n'));
        } else if (warning) {
          lines.push(`Warning: ${warning}`);
        }

        return {
          content: [{ type: 'text', text: lines.join('\n') }],
          structuredContent: data,
        };
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  server.registerTool(
    'generate_image',
    {
      title: 'Generate or edit an image with OpenRouter',
      description:
        "Generate or edit image files through OpenRouter's unified Image API using any image model from list_image_models. This is a paid API call that may take tens of seconds and writes image files to local disk. Pass model from list_image_models, or omit it to use OPENROUTER_IMAGE_MODEL. Pass references (local paths under allowed roots or http(s) URLs) to edit or guide generation. Returns absolute saved file paths and metadata; present those paths to the user. Prefer list_image_models/get_image_model first to choose a model with active endpoints and understand cost.",
      inputSchema: generateImageInputShape,
      outputSchema: generateImageOutputSchema,
      annotations: {
        title: 'Generate or edit an image with OpenRouter',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        const model = args.model ?? config.defaultModel;
        if (!model) {
          throw new ImagenError(
            'INVALID_INPUT',
            'A model is required. Call list_image_models to discover OpenRouter image models, then pass one as model (or set OPENROUTER_IMAGE_MODEL).',
          );
        }

        const outputDir = resolveOutputDirectory(
          config.outputDir,
          args.output_dir,
          config.cwd,
        );
        const filenamePrefix = args.filename_prefix
          ? sanitizeFilenamePrefix(args.filename_prefix)
          : undefined;

        await prepareOutputDirectory(outputDir);

        const referenceImages = await Promise.all(
          (args.references ?? []).map((reference) =>
            loadReferenceImage(reference, {
              cwd: config.cwd,
              roots: config.referenceRoots,
              maxBytes: config.maxReferenceBytes,
            }),
          ),
        );

        const response = await client.generateImage({
          model,
          prompt: args.prompt,
          ...(args.n !== undefined ? { n: args.n } : {}),
          ...(args.aspect_ratio !== undefined
            ? { aspectRatio: args.aspect_ratio }
            : {}),
          ...(args.resolution !== undefined
            ? { resolution: args.resolution }
            : {}),
          ...(args.size !== undefined ? { size: args.size } : {}),
          ...(args.quality !== undefined ? { quality: args.quality } : {}),
          ...(args.output_format !== undefined
            ? { outputFormat: args.output_format }
            : {}),
          ...(args.background !== undefined
            ? { background: args.background }
            : {}),
          ...(args.output_compression !== undefined
            ? { outputCompression: args.output_compression }
            : {}),
          ...(args.seed !== undefined ? { seed: args.seed } : {}),
          ...(referenceImages.length > 0
            ? {
                references: referenceImages.map(
                  (reference) => reference.image_url.url,
                ),
              }
            : {}),
          ...(args.provider
            ? { provider: args.provider as ProviderRouting }
            : {}),
        });

        const savedImages: SavedImage[] = [];
        for (let index = 0; index < response.data.length; index += 1) {
          const image = response.data[index];
          if (!image) continue;
          savedImages.push(
            await saveGeneratedImage({
              image,
              outputDir,
              filenamePrefix,
              index,
              total: response.data.length,
              requestedFormat: args.output_format,
            }),
          );
        }

        const data = {
          model,
          ...(response.meta.providerName
            ? { provider: response.meta.providerName }
            : {}),
          ...(response.meta.generationId
            ? { generation_id: response.meta.generationId }
            : {}),
          ...(response.usage ? { usage: response.usage } : {}),
          images: savedImages.map((image) => ({
            path: image.path,
            media_type: image.media_type,
            bytes: image.bytes,
          })),
        };

        const lines: string[] = [
          `Generated ${savedImages.length} image${savedImages.length === 1 ? '' : 's'} with ${model}${data.provider ? ` (provider: ${data.provider})` : ''}${data.generation_id ? ` (generation: ${data.generation_id})` : ''}.`,
          savedImages.map(formatSavedImage).join('\n'),
          'Files are saved locally at these absolute paths.',
        ];
        if (data.usage?.cost !== undefined) {
          lines.push(`Reported cost: $${data.usage.cost.toFixed(4)}`);
        }

        return {
          content: [{ type: 'text', text: lines.join('\n') }],
          structuredContent: data,
        };
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  return server;
}
