import { ImagenError } from './errors.js';

const MODEL_ID_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export function isValidModelId(modelId: string): boolean {
  return MODEL_ID_PATTERN.test(modelId);
}

export function assertValidModelId(modelId: string): string {
  if (!isValidModelId(modelId)) {
    const preview = modelId.length > 100 ? `${modelId.slice(0, 100)}...` : modelId;
    throw new ImagenError(
      'INVALID_MODEL',
      `Invalid OpenRouter model id "${preview}". Expected an "author/model-slug" id such as "google/gemini-nano-banana-3"; use list_image_models to discover valid ids.`,
    );
  }
  return modelId;
}

export function encodeModelIdPath(modelId: string): string {
  assertValidModelId(modelId);
  return modelId.split('/').map(encodeURIComponent).join('/');
}
