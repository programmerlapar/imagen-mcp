# imagen-mcp

Local [Model Context Protocol](https://modelcontextprotocol.io) server for generating and editing images through [OpenRouter's Image API](https://openrouter.ai/docs/guides/overview/multimodal/image-generation). Works with OpenCode and any stdio MCP client.

The agent can discover live image models, inspect serving endpoints and pricing, generate or edit images (with optional reference images), and receive saved local file paths instead of base64 data.

## Features

- **Live model discovery** — list/filter OpenRouter image models and inspect capabilities, endpoints, and per-image pricing.
- **Any OpenRouter image model** — no hardcoded model list; model selection is agent-driven.
- **Full generation controls** — `n`, aspect ratio, resolution/size, quality, format, background, compression, seed, provider routing.
- **Image editing / references** — local files (restricted to allowed roots) and http(s) URLs, up to 16 references.
- **Saved outputs** — files written to a configurable local directory with collision-free names; tool returns absolute paths plus provider/generation id/cost metadata.
- **Cost & safety guardrails** — discovery is free and keyless; generation validates preflight before spending credits; no automatic paid retries; API key is never logged.
- **Tested end-to-end** — mock OpenRouter server tests and stdio MCP client tests.

## Requirements

- Node.js >= 20 (tested on Node 22)
- An [OpenRouter API key](https://openrouter.ai/keys) with credits for the models you use

## Quick start

```bash
git clone https://github.com/programmerlapar/imagen-mcp.git
cd imagen-mcp
npm ci
npm run build
npm test
```

The server entrypoint is `dist/index.js`, run over stdio. Put your key in the project `.env` (loaded automatically, gitignored) or export it in the environment:

```bash
cp .env.example .env
# edit .env and set OPENROUTER_API_KEY=...
chmod 600 .env
node /absolute/path/to/imagen-mcp/dist/index.js
```

It prints nothing to stdout (reserved for MCP JSON-RPC) and waits for a client. Configure it in your MCP client as shown below.

## Configuration

At startup, the server loads `<project-root>/.env` (next to `dist/index.js`) automatically, regardless of the working directory your MCP client uses. Real process environment variables take precedence: a non-empty env var overrides the `.env` value, while unset or empty vars fall back to `.env`. Put values in `.env`, shell exports, or your MCP client's `env`/`environment` block.

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `OPENROUTER_API_KEY` | For generation | — | OpenRouter API key. Missing key only fails `generate_image`, so model discovery still works. |
| `OPENROUTER_IMAGE_MODEL` | No | — | Default model (`author/slug`) when `generate_image.model` is omitted. |
| `OPENROUTER_BASE_URL` | No | `https://openrouter.ai/api/v1` | Override API base URL (tests/local proxy). |
| `IMAGEN_MCP_OUTPUT_DIR` | No | `~/imagen-mcp-output` | Directory where generated images are saved (`~` expanded). |
| `IMAGEN_MCP_REFERENCE_ROOTS` | No | server working directory | Path-delimiter-separated directories allowed as sources for local reference images. |
| `IMAGEN_MCP_TIMEOUT_MS` | No | `300000` | Request timeout in ms (1,000–3,600,000). |
| `IMAGEN_MCP_MAX_REFERENCE_MB` | No | `25` | Max size per local reference image in MB (1–1,024). |
| `IMAGEN_MCP_ENV_FILE` | No | `<project-root>/.env` | Process-env only: override `.env` location (relative to project root; `~` expanded). Set to an empty string to disable `.env` loading. |

See [`.env.example`](.env.example) for a template. Keep `.env` private (`chmod 600`); it is already in `.gitignore`.

## OpenCode integration

OpenCode was used as the primary integration target. Put `OPENROUTER_API_KEY` in the `imagen-mcp` project `.env` (recommended), or export it in the shell before launching OpenCode, or pass it via the MCP `environment` block. After adding the config, restart OpenCode and run `opencode mcp list` to confirm `imagen` is connected.

### Newer schema (`mcp.servers`)

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "imagen": {
        "type": "local",
        "command": ["node", "<absolute-path-to-repository>/dist/index.js"],
        "timeout": { "execution": 300000 }
      }
    }
  }
}
```

### Legacy/direct schema (`mcp.<name>`)

Used by older OpenCode configs (including OpenCode 1.19.6's existing style):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "imagen": {
      "type": "local",
        "command": ["node", "<absolute-path-to-repository>/dist/index.js"],
      "enabled": true,
      "timeout": 300000
    }
  }
}
```

If the key is not in the project `.env` or the shell, add:

```jsonc
"environment": {
  "OPENROUTER_API_KEY": "{env:OPENROUTER_API_KEY}"
}
```

using an env var present in OpenCode's environment, or the literal key (not recommended).

Notes:

- Keep both config paths (`~/.config/opencode/opencode.jsonc` or project `opencode.json`).
- **Set a long timeout** (at least `300000` ms / 300 s). Older OpenCode local MCP configs default to 5 seconds per request, which aborts real image generations. Set `IMAGEN_MCP_TIMEOUT_MS` no higher than the host timeout.
- OpenCode exposes the MCP tools as `imagen_list_image_models`, `imagen_get_image_model`, and `imagen_generate_image` (or grouped under Code Mode if enabled).
- Restart OpenCode after editing config; MCP config loads at startup.

Example prompts:

- "Use the imagen tools to show me the available image models, then generate a 1024x1024 image of a red panda astronaut with the model you recommend."
- "Generate a 16:9 hero image of a cozy coffee shop and save it in ./public/images."
- "Edit ./public/images/hero.png to add a neon sign that says 'BREW' using a reference image."

## Other MCP clients

Any stdio MCP client can run `node /absolute/path/to/imagen-mcp/dist/index.js`. The project `.env` is loaded automatically; if you prefer client-managed env, the `env` block works too. For clients using the common `mcpServers` JSON shape (Claude Desktop, Cursor, etc.):

```json
{
  "mcpServers": {
    "imagen": {
      "command": "node",
      "args": ["<absolute-path-to-repository>/dist/index.js"],
      "env": {
        "OPENROUTER_API_KEY": "sk-or-v1-...",
        "IMAGEN_MCP_OUTPUT_DIR": "<absolute-path-to-output-directory>"
      }
    }
  }
}
```

Avoid committing real keys to config files; use your client's secret/environment interpolation or shell-inherited environment when supported.

Replace the example paths above with the absolute path to your local checkout. The repository is source-installable; the npm package is intentionally marked private and is not published to the npm registry.

## Tools

### `list_image_models` (read-only, free)

List and filter OpenRouter image models.

- `query` — optional case-insensitive match on model id/name/description.
- `free_only` — only `:free` models.
- `supports_reference_images` — filter by image-editing/reference support.
- `aspect_ratio` — e.g. `"16:9"`, `"auto"`.
- `output_format` — `png`, `jpeg`, `webp`, `svg`, `gif`.
- `limit` — 1–100, default 25.

Returns model ids, names, capabilities, and pricing summary.

### `get_image_model` (read-only, free)

Inspect one model before using it.

- `model` — required model id, e.g. `google/gemini-2.5-flash-image`.

Returns capabilities, serving endpoints, provider pricing, supported parameters, and `available: false` with a warning if the catalog lists the model but its endpoint list is currently empty.

### `generate_image` (writes files, spends credits)

Generate or edit images.

- `prompt` (required) — text prompt.
- `model` — optional; falls back to `OPENROUTER_IMAGE_MODEL`.
- `n` — 1–10 images per request.
- `aspect_ratio` — `"auto"` or `W:H` (e.g. `16:9`, `2.35:1`).
- `resolution` — e.g. `1K`, `2K`, `4K`, `512`.
- `size` — resolution tier or pixels (`2048x2048`).
- `quality` — `auto`, `low`, `medium`, `high`, `xhigh`, `max`.
- `output_format` — `png`, `jpeg`, `webp`, `svg`, `gif`.
- `background` — `auto`, `transparent`, `opaque`.
- `output_compression` — 0–100 for webp/jpeg.
- `seed` — integer seed.
- `references` — up to 16 local paths or http(s) URLs for image editing/reference conditioning.
- `provider` — routing options: `only`, `order`, `ignore`, `sort`, `allow_fallbacks`, `zdr`, `data_collection`, `options`.
- `output_dir` — override save directory for this call.
- `filename_prefix` — safe filename prefix (extension stripped; no path separators).

Returns for each saved image: absolute `path`, `media_type`, `bytes`; plus `model`, optional `provider`, optional `generation_id`, and `usage` (`cost`, token counts). Files get unique names and never overwrite existing files.

Each tool sets MCP annotations (`readOnlyHint` for discovery, `destructiveHint: false`, `openWorldHint: true` where network access applies).

## Security and limits

- `OPENROUTER_API_KEY` is sent only in the `Authorization` header to `OPENROUTER_BASE_URL`; remote API URLs must use HTTPS, with HTTP allowed only for localhost loopback testing. The key is never logged or returned. The optional project `.env` is read locally at startup, should be `chmod 600`, and is ignored by `.gitignore`.
- Environment precedence is intentional: real non-empty env vars override `.env`, so a shell/client-provided key wins over a stale file entry; empty env values fall back to `.env`.
- Local reference images must resolve inside `IMAGEN_MCP_REFERENCE_ROOTS` (default: server cwd). Path traversal and symlink escapes are blocked; only PNG/JPEG/WebP/GIF are accepted; size is capped. Inline `data:` and `file://` reference URLs are rejected.
- Output filenames reject separators, leading dots, and `..`; writes use exclusive create to avoid overwriting files or clobbering symlinks.
- No automatic retries on paid generation calls; a timeout may mean the provider is still billing, so check OpenRouter activity before retrying.
- URL-only image responses are rejected instead of fetched, preventing a provider-returned URL from reaching local or internal services.
- Prompt and reference data are sent to OpenRouter and your selected model provider; review OpenRouter's data policies for sensitive material.

## Troubleshooting

| Symptom | Likely cause / fix |
| --- | --- |
| `MISSING_API_KEY` | `OPENROUTER_API_KEY` is not set in the environment or the project `.env`. Add it to `.env`, export it before launching OpenCode, or add it to the client's `env`; check `IMAGEN_MCP_ENV_FILE` if disabled/overridden. |
| Tool call times out in OpenCode | Increase the MCP client timeout (e.g. `timeout: 300000` legacy or `timeout.execution` 300000 newer) and ensure `IMAGEN_MCP_TIMEOUT_MS` is not larger than it. |
| `available: false` from `get_image_model` | The catalog lists the model but it has no serving endpoint; choose another model from `list_image_models`. |
| `BAD_REQUEST` / unsupported parameter | The chosen model may not support that parameter; inspect `capabilities` via `get_image_model` or omit optional fields. |
| `INSUFFICIENT_CREDITS` / 402 | Add credits to OpenRouter or choose a cheaper model (compare pricing with `get_image_model`). |
| `REFERENCE_NOT_ALLOWED` | Local reference is outside `IMAGEN_MCP_REFERENCE_ROOTS`; widen roots or use an http(s) URL. |
| OpenCode doesn't show tools | Restart OpenCode; run `opencode mcp list` and check config path/schema. |
| `MODEL_NOT_FOUND` | Re-run `list_image_models`; model ids change over time. |

## Development

```bash
npm run build      # compile src/ -> dist/
npm run typecheck  # tsc --noEmit
npm test           # build + node:test suites (mock server + stdio MCP e2e)
npm start          # run server over stdio
```

Tests need no API key or network access; they start a local mock OpenRouter HTTP server and spawn the built server through the MCP SDK client. The test harness disables project `.env` loading (`IMAGEN_MCP_ENV_FILE=""`), so local secrets are never read or used by tests.

Project layout:

- `src/index.ts` — stdio entrypoint
- `src/server.ts` — MCP tools, schemas, output formatting
- `src/openrouter.ts` — OpenRouter Image API client
- `src/files.ts` — reference validation and safe image file writing
- `src/config.ts` — environment config loading/validation
- `src/model-id.ts`, `src/errors.ts` — model id handling and typed errors
- `test/` — unit and end-to-end tests
- [`docs/PRD.md`](docs/PRD.md) — product requirements, architecture, stack comparison, risks

## License

This project is licensed under the MIT License. See [`LICENSE`](LICENSE) for details.
