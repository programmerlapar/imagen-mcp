# PRD: imagen-mcp — OpenRouter Image Generation MCP Server

- **Status:** Implemented (v0.1.0)
- **Date:** 2026-12-27
- **Owner:** programmerlapar
- **Repository:** `imagen-mcp`
- **Related docs:** [README](../README.md), [OpenRouter Image Generation docs](https://openrouter.ai/docs/guides/overview/multimodal/image-generation)

## 1. Executive summary

`imagen-mcp` is a local Model Context Protocol (MCP) server that lets any MCP-capable agent generate and edit images through [OpenRouter's unified Image API](https://openrouter.ai/api/v1/images). It discovers image models dynamically from OpenRouter, lets the agent select a model by capability or cost, generates images from prompts plus optional reference images, saves the resulting files locally, and returns their absolute paths.

The primary integration target is [OpenCode](https://opencode.ai), with standard stdio MCP compatibility for other agents (Claude Desktop, Cursor, Claude Code, Codex, etc.).

**Stack recommendation: TypeScript (Node.js).** Image generation is a network-bound, provider-latency-bound workload (seconds to minutes per image), so runtime speed differences between TypeScript, Rust, and Python are irrelevant to the critical path. TypeScript provides the official MCP SDK, strong end-to-end typing with Zod, a single-command distribution path (`node dist/index.js` or `npx`), and the least friction with OpenCode's MCP configuration.

## 2. Problem and context

Agents can write code and call tools, but they cannot natively generate or edit raster images. Existing options are fragmented:

- Direct provider integrations (OpenAI Images, Gemini, Flux, etc.) require one SDK, API key, and request shape per provider.
- Writing ad-hoc scripts per task duplicates file handling, validation, error handling, and cost logic.
- OpenCode has an image-generation skill for OpenAI's API, but it requires `OPENAI_API_KEY`, is hardcoded to one model, and is not reusable by other MCP agents.
- OpenRouter now exposes a unified Image API (`POST /api/v1/images`, `GET /api/v1/images/models`) with 60+ image models, provider routing, pricing metadata, reference-image editing, and live capability discovery.

An MCP server turns that API into portable agent tools: discover models, inspect availability and price, generate/edit, and receive local file paths.

## 3. Goals and non-goals

### Goals

1. Provide a standard stdio MCP server usable by OpenCode and any other MCP client.
2. Authenticate to OpenRouter only with `OPENROUTER_API_KEY` from the process environment or the project `.env` file; never log or expose it.
3. Without spending credits, let agents:
   - list image models with declared capabilities and filters;
   - inspect a model's serving endpoints, pricing, and availability.
4. Generate and edit images using any OpenRouter image model, including reference images from local files or HTTP(S) URLs.
5. Persist outputs locally with safe, collision-free filenames and return absolute paths plus metadata (provider, generation id, usage/cost).
6. Surface actionable errors for missing keys, unsupported parameters, unavailable models, insufficient credits, rate limits, timeouts, and bad references.
7. Prefer simple, auditable code and deterministic tests over premature abstraction.

### Non-goals (v0.1)

- No hosted/remote MCP transport; local stdio only.
- No streaming progress or async job polling (`POST /api/v1/images/jobs` is not used yet).
- No image gallery, web UI, or built-in prompt enhancement.
- No multi-turn encrypted edit state (`image_edit_details`) forwarding yet.
- No automatic paid retries.
- No key management, rotation, or remote secret store; the project `.env` and host environment supply the key.
- No npm publication; the package is private and runs from the local build.

## 4. Personas and user stories

### Persona A — OpenCode user building a web app

- *As an OpenCode user, I want my agent to create hero images, icons, or mockups on request, so I can use the assets directly in my project.*
- *As an OpenCode user, I want the agent to show me available image models and their cost before spending credits.*
- *As an OpenCode user, I want the agent to edit an existing local image using a reference image, so I can iterate on visual assets.*

### Persona B — Agent power user with multiple MCP clients

- *As a Claude Desktop / Cursor / Codex user, I want the same image generation tools available through standard MCP configuration, without rewriting scripts per client.*
- *As a developer, I want generation failures to return clear, actionable messages instead of raw HTTP bodies or stack traces.*

### Core journey (OpenCode)

1. User asks: "Generate a 16:9 hero image of a red panda astronaut."
2. Agent calls `list_image_models` (optionally filtered by `aspect_ratio: "16:9"`, `output_format: "png"`).
3. Agent optionally calls `get_image_model` on a candidate to verify serving endpoints and per-image price.
4. Agent calls `generate_image` with prompt, model, aspect ratio, and optional output directory.
5. Server calls OpenRouter, saves the image locally, and returns paths plus cost metadata.
6. Agent attaches or references the saved file path in its response.

## 5. Functional requirements

| ID | Requirement | Acceptance |
| --- | --- | --- |
| FR-1 | Server runs over MCP stdio and registers exactly three tools: `list_image_models`, `get_image_model`, `generate_image`. | `tools/list` returns all three with schemas and annotations. |
| FR-2 | Model discovery returns OpenRouter's image model catalog with concise capability summaries; supports filters `query`, `free_only`, `supports_reference_images`, `aspect_ratio`, `output_format`, and `limit`. | Filters combine with AND; `total_matching` reports pre-limit count; catalog cached 5 minutes per process. |
| FR-3 | Model inspection returns capabilities, serving endpoints, pricing lines (billable/unit/cost/variant), supported parameters, and an explicit availability warning when no endpoints are published. | Models whose endpoint response has an empty `endpoints` array report `available: false` with a warning (covered by mock tests); unknown model returns an actionable error pointing to `list_image_models`. |
| FR-4 | Image generation maps all supported OpenRouter Image API parameters: `model`, `prompt`, `n`, `aspect_ratio`, `resolution`, `size`, `quality`, `output_format`, `background`, `output_compression`, `seed`, `input_references`, and `provider` routing. | Request payload uses `POST /api/v1/images` with `response_format: "b64_json"`; undefined fields are omitted. |
| FR-5 | Reference images accept local paths and `http(s)` URLs; local files are encoded as `data:image/...;base64,...`. | Local paths restricted to allowed reference roots; PNG/JPEG/WebP/GIF only; size-capped. Inline data URLs and `file://` are rejected. |
| FR-6 | Generated images are saved locally without overwriting existing files, with extension inferred from `media_type`, bytes, or requested format. | Single image writes `<prefix>.<ext>`; multiple images write `<prefix>-<n>.<ext>`; collisions append `-2`, `-3`, etc. |
| FR-7 | `generate_image` returns structured metadata and readable text including absolute file paths, model, provider, generation id, and usage cost when available. | Structured output validates against declared MCP output schema; text includes each path. |
| FR-8 | If `model` is omitted, use `OPENROUTER_IMAGE_MODEL`; if that is also unset, return an actionable error naming both `list_image_models` and `OPENROUTER_IMAGE_MODEL`. | Verified by end-to-end test. |
| FR-9 | No paid OpenRouter request is attempted when local preflight fails (missing model, invalid output prefix, invalid reference, missing API key). | Verified by request counting tests. |
| FR-10 | API errors map to specific error codes and messages; secrets are never included in output or logs. | 400/401/402/403/404/429/5xx mapping tests; key only sent in `Authorization` header. |
| FR-11 | Configuration validates env vars at startup and fails with `CONFIG_ERROR` for invalid values. | Invalid timeout, size limit, base URL, and default model values rejected. |
| FR-12 | Runtime requires Node.js >= 20 and builds to `dist/index.js` with shebang and executable bit. | `npm run build`, `npm test`, `npm run typecheck` pass. |
| FR-13 | Load optional `<project-root>/.env` at startup; non-empty process env overrides `.env`; unset/empty env falls back to `.env`; `IMAGEN_MCP_ENV_FILE` overrides the path or disables loading when empty. | Unit tests cover parsing/precedence/missing/custom paths; stdio e2e test proves generation uses a key from an env file when process env is empty. `.env` is gitignored and documented `chmod 600`. |

## 6. Tool contracts

Tool names are exported to OpenCode as `imagen_<tool>` by MCP naming conventions; direct MCP clients see the raw names below.

### 6.1 `list_image_models` (read-only, free)

- **Input**
  - `query?: string` — case-insensitive match on id/name/description (1–100 chars).
  - `free_only?: boolean` — ids ending in `:free`.
  - `supports_reference_images?: boolean` — filter models that do/don't accept references.
  - `aspect_ratio?: string` — declared enum support (e.g. `"16:9"`, `"auto"`).
  - `output_format?: "png" | "jpeg" | "webp" | "svg" | "gif"`.
  - `limit?: number` — 1–100, default 25.
- **Output (structured)**
  - `total_matching`, `count`, `models[]` with `id`, `name`, optional `description`, optional `supports_streaming`, and `capabilities` (`references: {min,max}`, `max_n`, `aspect_ratios`, `resolutions`, `output_formats`, `supports_size`, `supports_seed`, `supports_quality`, `supports_background`, `supports_input_images`).
- **Behavior:** reads `GET /api/v1/images/models`; cached 5 minutes; never calls a paid endpoint.
- **Errors:** network/timeout/upstream errors returned as `isError: true` tool results.

### 6.2 `get_image_model` (read-only, free)

- **Input**
  - `model: string` — required OpenRouter image model id.
- **Output (structured)**
  - `id`, `name`, optional `description`, `available`, optional `warning`, `capabilities`, `endpoints[]` with `provider_slug`, optional `provider_name`/`provider_tag`, optional `supports_streaming`, `pricing[]` (`billable`, `unit`, `cost_usd`, optional `variant`), optional `supported_parameters`, optional `allowed_passthrough_parameters`.
- **Behavior:** validates the model exists in the catalog, then fetches `GET /api/v1/images/models/{author}/{slug}/endpoints` (colon in `:free` ids URL-encoded). An empty `endpoints` array yields `available: false` and a warning; this prevents wasting a paid call on catalog-listed models that currently have no serving provider.
- **Errors:** unknown model → `MODEL_NOT_FOUND` with pointer to `list_image_models`; upstream 404 → `NOT_FOUND` with the same suggestion.

### 6.3 `generate_image` (writes files, spends credits)

- **Input**
  - `prompt: string` — required, 1–20,000 chars.
  - `model?: string` — model id; falls back to `OPENROUTER_IMAGE_MODEL`.
  - `n?: number` — 1–10 (provider support varies).
  - `aspect_ratio?: string` — `"auto"` or `W:H` ratios (including decimals like `2.35:1`).
  - `resolution?: string` — e.g. `1K`, `2K`, `4K`, `512`.
  - `size?: string` — tier (`2K`) or pixels (`2048x2048`).
  - `quality?: "auto" | "low" | "medium" | "high" | "xhigh" | "max"`.
  - `output_format?: "png" | "jpeg" | "webp" | "svg" | "gif"`.
  - `background?: "auto" | "transparent" | "opaque"`.
  - `output_compression?: number` — 0–100 for webp/jpeg.
  - `seed?: number` — 0–2,147,483,647.
  - `references?: string[]` — up to 16 local paths or http(s) URLs.
  - `provider?: object` — `only`, `order`, `ignore`, `sort`, `allow_fallbacks`, `zdr`, `data_collection`, `options`.
  - `output_dir?: string` — directory override; relative to server working directory, `~` expanded.
  - `filename_prefix?: string` — safe basename prefix, optional extension stripped.
- **Output (structured)**
  - `model`, optional `provider`, optional `generation_id`, optional `usage` (`prompt_tokens`, `completion_tokens`, `total_tokens`, `cost`), `images[]` with absolute `path`, `media_type`, `bytes`.
- **Flow**
  1. Resolve model; validate filename prefix; resolve and pre-create output directory; load and validate all references.
  2. Require `OPENROUTER_API_KEY` (checked before any HTTP request).
  3. `POST /api/v1/images` with `response_format: "b64_json"` and provider routing; timeout `IMAGEN_MCP_TIMEOUT_MS` (default 300 s).
  4. Decode base64, detect format, and write unique files atomically with `wx`. Reject URL-only responses rather than fetching provider-controlled URLs from the local host.
  5. Return structured metadata and human-readable text.
- **Errors:** `MISSING_API_KEY`, `INVALID_MODEL`, `INVALID_INPUT`, `REFERENCE_NOT_FOUND`, `REFERENCE_NOT_ALLOWED`, `REFERENCE_UNSUPPORTED`, `BAD_REQUEST`, `UNAUTHORIZED`, `INSUFFICIENT_CREDITS`, `NOT_FOUND`, `RATE_LIMITED`, `TIMEOUT`, `UPSTREAM_ERROR`, `INVALID_RESPONSE`, `FILE_ERROR`.

## 7. Architecture

```
Agent (OpenCode / Claude / Cursor / ...)
        │  MCP stdio (JSON-RPC)
        ▼
imagen-mcp (Node.js, TypeScript)
  ├─ server.ts      tool registration, schemas, summaries, preflight
  ├─ openrouter.ts  Image API client, caching, error mapping
  ├─ files.ts       reference validation/encoding, safe image writing
  ├─ env.ts         project .env loading with env precedence
  ├─ config.ts      env parsing/validation
  ├─ model-id.ts    model id validation + URL path encoding
  └─ errors.ts      typed error codes
        │  HTTPS (Authorization: Bearer $OPENROUTER_API_KEY)
        ▼
OpenRouter Image API
  ├─ GET  /api/v1/images/models
  ├─ GET  /api/v1/images/models/{author}/{slug}/endpoints
  └─ POST /api/v1/images
        │
        ▼
Local output directory (default ~/imagen-mcp-output)
```

### Design decisions

- **Dedicated Image API, not chat completions.** Image-only models reject `/chat/completions`; all model discovery uses `/images/models`, and generation always uses `POST /images`.
- **`response_format: "b64_json"`.** Avoids 24-hour signed URL expiry and a second network hop. URL-only responses are rejected rather than fetched from the local host.
- **Model selection is agent-driven.** No hardcoded model list; the catalog changes frequently (70 models observed on 2026-12-27). Agents discover and inspect before generating.
- **Return paths, not image bytes.** MCP text/structured outputs stay small and token-efficient; agents can open/reference the saved files.
- **Preflight before spend.** References, output directory, filename prefix, and model selection are validated before the paid POST.
- **No automatic retries on generation.** Retrying a timed-out paid request can double-charge; errors tell the user/agent what happened.
- **Read-only discovery is credential-tolerant.** `list_image_models` works without a key; only generation requires `OPENROUTER_API_KEY`.
- **Project `.env` convenience with explicit-env precedence.** The server loads `<project-root>/.env` (independent of MCP client cwd), but real non-empty process env vars win and empty env vars fall back to the file. Secrets stay out of client config and `.env` stays gitignored (`chmod 600` recommended).

## 8. Configuration

| Env var | Required | Default | Description |
| --- | --- | --- | --- |
| `OPENROUTER_API_KEY` | For generation | — | Bearer token; never logged. Missing key yields `MISSING_API_KEY` only on generation. |
| `OPENROUTER_IMAGE_MODEL` | No | — | Default model when `generate_image.model` is omitted; validated as `author/slug`. |
| `OPENROUTER_BASE_URL` | No | `https://openrouter.ai/api/v1` | HTTPS base URL override; HTTP is allowed only for localhost loopback testing. |
| `IMAGEN_MCP_OUTPUT_DIR` | No | `~/imagen-mcp-output` | Default output directory; `~` expanded. |
| `IMAGEN_MCP_REFERENCE_ROOTS` | No | server working directory | Path-delimited allowed directories for local reference images. |
| `IMAGEN_MCP_TIMEOUT_MS` | No | `300000` | Per-request timeout, 1,000–3,600,000 ms. |
| `IMAGEN_MCP_MAX_REFERENCE_MB` | No | `25` | Per-reference file size limit, 1–1,024 MB. |
| `IMAGEN_MCP_ENV_FILE` | No | `<project-root>/.env` | Process-env only: override `.env` location (relative to project root; `~` expanded). Empty string disables `.env` loading. |

At startup the server loads `<project-root>/.env` automatically. Non-empty process environment variables override `.env` values; unset or empty variables fall back to `.env`. The `.env` file is gitignored and should be `chmod 600`. This lets OpenCode use the key without storing it in MCP config or requiring shell exports.

## 9. OpenCode and agent integration

### OpenCode (installed 1.19.6)

Verified with a temporary config and global config using `opencode mcp list`: server shows `✓ imagen connected`. The key comes from the project `.env` (recommended) or the environment; no env block is needed in the server entry.

Legacy/direct shape for OpenCode configurations using the direct `mcp.<name>` form:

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

Current docs/V2 shape:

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

Important integration notes:

- Put `OPENROUTER_API_KEY` in the repository's `.env` file (`chmod 600`, gitignored), or export it before launching OpenCode, or add an `environment` block with `{env:OPENROUTER_API_KEY}` if using a host environment variable. OpenCode's saved provider credential in `auth.json` is not automatically exposed to MCP servers.
- Set a long execution timeout (≥ `IMAGEN_MCP_TIMEOUT_MS`). Older OpenCode local MCP configs default to 5 seconds per request, which will abort real image generations.
- Restart OpenCode after editing config; MCP config is loaded at startup.
- OpenCode exposes tools as `imagen_list_image_models`, `imagen_get_image_model`, `imagen_generate_image` (or grouped under Code Mode).

### Other agents

Any client with stdio MCP support uses the same command and environment:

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

The project `.env` is loaded automatically, so the `env` block above is optional for clients that manage environment explicitly (for example, when the project directory is read-only or shared).

Coordination with OpenCode skill/tool naming: if an agent has a native image tool, MCP tools remain available; prompts should prefer the MCP `imagen` tools when OpenRouter model selection is desired.

## 10. Security and privacy

**Trust boundaries:** agent tool arguments, local reference file paths, OpenRouter responses, and host environment.

- **API key:** read from `OPENROUTER_API_KEY` in the process environment or project `.env`; sent only in the `Authorization` header to `OPENROUTER_BASE_URL`. Remote API URLs must use HTTPS; HTTP is allowed only for localhost loopback testing. Never returned in tool output or error messages. Error text from OpenRouter is truncated to 500 chars and never includes the key. `.env` is gitignored, should be `chmod 600`, and real env values override file values to avoid stale secrets shadowing explicit config.
- **No secret echo:** prompts and reference images are sent to OpenRouter by design; tool output never echoes prompts or reference URLs.
- **Local file upload restriction:** reference paths are resolved with `realpath` and must be inside `IMAGEN_MCP_REFERENCE_ROOTS` (default: server working directory). This limits prompt-injection-driven exfiltration of arbitrary local files. `file://`, `data:` and other schemes are rejected; only `http(s)` URLs pass through.
- **Reference validation:** supports only PNG/JPEG/WebP/GIF by magic bytes; rejects symlinks escaping roots, non-files, empty/oversized files.
- **Write safety:** `filename_prefix` rejects path separators, leading dots, whitespace; output files use exclusive create (`wx`), preventing overwrite and symlink clobbering.
- **SSRF boundary:** reference URLs are sent to OpenRouter for processing; generated image URL responses are not fetched locally, so provider-returned URLs cannot target local or internal services.
- **Output directory:** configurable by user/agent; the tool can write into directories the OS user can access, matching agent file permissions. Hosts should restrict tool permissions if needed.
- **Stdio protocol hygiene:** stdout is reserved for JSON-RPC; diagnostics go to stderr. No debug logging of requests or keys.
- **Cost safety:** only `generate_image` is paid; no automatic retries; discovery tools are free and cached.

## 11. Reliability and error handling

| Condition | Behavior |
| --- | --- |
| Missing key | `MISSING_API_KEY` before any network call; guidance to set env, never chat. |
| Invalid model id | `INVALID_MODEL` before network; guidance to use `list_image_models`. |
| Model not in catalog | `MODEL_NOT_FOUND` with discovery hint. |
| Catalog model with no endpoints | `get_image_model` returns `available: false` + warning; generation 404 includes endpoint hint. |
| 400 parameter mismatch | `BAD_REQUEST` includes provider message + hint to check model capabilities. |
| 401/402/403/429 | Specific code + remediation (key, credits, permissions, wait/retry). |
| 5xx | `UPSTREAM_ERROR`, no automatic retry note. |
| Timeout | `TIMEOUT` with configured ms; suggests raising timeout or faster model. |
| Bad reference | `REFERENCE_*` errors before paid call; allowed roots shown. |
| Malformed/empty image response | `INVALID_RESPONSE`; no partial files written. |
| Write failure | `FILE_ERROR` with path and OS reason. |

## 12. Performance

- Discovery is a single GET; catalog cached in memory for 5 minutes per process.
- Generation latency is dominated by the upstream model/provider (seconds to ~90+ s), not local runtime.
- Base64 response chosen to remove a secondary download step; image sizes are handled in memory then written once.
- MCP response size stays small (paths/metadata only), avoiding token bloat in agent context.
- Cold start of the Node process is well under 1 second locally.

## 13. Tech stack decision: TypeScript vs Rust vs Python

**Decision: TypeScript on Node.js 22 (engines >=20), ESM, official `@modelcontextprotocol/sdk`, Zod, TypeScript 7 compiler, `tsx` + `node:test` for tests.**

| Criterion | TypeScript | Rust | Python |
| --- | --- | --- | --- |
| Critical-path speed | Instant local overhead; network-bound | Fastest CPU/memory; negligible gain here | Slower startup than Node in some setups; still negligible vs 30–90 s image gen |
| MCP ecosystem | Official SDK, active reference implementations, Zod schemas, stdio tested | Community SDKs; less mature, more glue | Official Python SDK exists; async + sync variants; packaging variance |
| Distribution to agents | `node dist/index.js` / `npx`; easy JSON config; no per-platform binary | Must build/ship macOS/Linux/Windows binaries; `cargo install` or releases | Requires Python env/venv/uv/pipx; path and dependency isolation can break in GUI-launched apps (e.g. Claude Desktop) |
| Type safety / schemas | Strong TS + Zod, JSON Schema generated by SDK | Strongest compile-time; more boilerplate for JSON schemas | Type hints optional; runtime schema library needed |
| Development speed & maintainability | Fast; compact codebase (a few thousand lines of source and tests) | Slower iteration, lifetimes/async runtime overhead | Fast to write; harder to keep large tool schemas typed without extra tooling |
| Fit with OpenCode / agent tooling | Same ecosystem as OpenCode (TypeScript/JSON config), easiest for users to run and patch | Better if distributing a single self-contained binary at scale | Good for quick scripts, less ideal for zero-friction MCP config across clients |

**Why not Rust:** runtime speed is irrelevant because the bottleneck is OpenRouter/provider generation time; Rust's single-binary benefit isn't worth the extra MCP SDK glue and cross-platform build/release workflow for v0.1. Revisit if this becomes a high-throughput hosted service or needs strict memory bounds.

**Why not Python:** viable and quick, but distributing a stdio MCP server to GUI agents requires reliable Python discovery/venv management; TypeScript/Node matches the local runtime already present for OpenCode tooling and yields typed end-to-end contracts with minimal dependencies.

## 14. Testing and verification

- **Unit tests** (`test/openrouter.test.ts`): live local mock HTTP server; catalog caching, endpoint encoding (`:free`), payload construction, missing key, 400/401/402/403/404/429/5xx mapping, timeout, malformed response.
- **File tests** (`test/files.test.ts`): magic-byte sniffing, reference encoding, root/traversal/symlink restrictions, extension inference, unique/indexed filenames, URL-only provider response rejection, invalid base64/format.
- **Config tests** (`test/config.test.ts`): defaults, env parsing, `~` expansion, path-delimiter roots, invalid numeric/URL/model values.
- **Env loader tests** (`test/env.test.ts`): `.env` parsing (comments, `export`, quotes, inline comments, CRLF, invalid lines), precedence (non-empty env wins, unset/empty falls back), missing file, disable via empty path, default/relative/absolute path resolution.
- **End-to-end MCP tests** (`test/server.test.ts`): spawns built server through `StdioClientTransport`; lists tools/schemas/annotations; calls all three tools; verifies payload, saved bytes, errors, preflight no-POST behavior, keyless discovery, key loaded from env file when process env is empty; validates structured output schemas. Test helper disables project `.env` loading (`IMAGEN_MCP_ENV_FILE=""`) so tests never read real local secrets.
- **Live catalog check**: `GET /api/v1/images/models` public endpoint (70 models at time of writing) verified against the client's model-id regex and summary logic.
- **OpenCode integration check**: `opencode mcp list` reports `✓ imagen connected` for both legacy and V2 local config shapes; project `.env` key loading verified via unit/e2e tests and actual loader check (no paid call in tests).
- **Gates**: `npm run typecheck`, `npm test` (34 tests / 5 suites, builds first), `npm audit` (see final verification report).

## 15. Success metrics

- User can install, configure, and list models in under 5 minutes.
- `opencode mcp list` shows `imagen` connected on first try with valid config.
- Agent completes list → inspect → generate without manual API calls.
- Generated file exists at returned path with correct format and non-zero size.
- Zero secrets in logs/output; zero paid calls on discovery or failed preflight.
- Test suite passes deterministically without network/API key.

## 16. Milestones

| Phase | Scope | Status |
| --- | --- | --- |
| M0 | PRD, stack decision, scaffold | Done |
| M1 | Model discovery/inspection, generation, file saving, config, tests | Done (v0.1.0) |
| M2 | OpenCode integration docs + local global-config registration; project `.env` key support; end-to-end verification | Done |
| M3 (future) | Streaming progress, async jobs, HTTP transport, upload/gallery, encrypted edit state forwarding, npm publish | Not started |

## 17. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| OpenRouter API/catalog changes | Dynamic discovery; flexible param validation; clear error hints; tests use fixtures; live check performed. |
| Paid generation failures/timeouts | No auto-retry; preflight before POST; timeout configurable; actionable errors. |
| Prompt-injection file exfiltration via references | Default roots = cwd; explicit `IMAGEN_MCP_REFERENCE_ROOTS`; realpath + root containment; no data/file URLs. |
| Credential leakage | Env or `chmod 600` gitignored project `.env`; header-only use; never logged/echoed; error text bounded; explicit env values override `.env`. |
| Model listed with no serving endpoint | `get_image_model` availability check + warning; 404 hint to switch models. |
| Agent timeout in OpenCode | Document long `timeout` (300000+ ms); default 300 s generation timeout. |
| Disk clutter / overwrites | Unique exclusive filenames, optional prefix, configurable output dir. |

## 18. Future work and open questions

- Stream partial images or progress updates if MCP client supports it.
- Async jobs for very slow models and resumable polling.
- Optional remote HTTP transport with explicit auth for shared use.
- Multi-turn editing (`image_edit_details`) and provider passthrough options surfaced in schema.
- Configurable model allowlist/cost cap (e.g. reject models above price threshold) for safer agent autonomy.
- Automatic cost estimate from `get_image_model` before generation.
- Image dimension metadata via lightweight header parsing.
- Publish to npm under a verified package name and add CI.

## 19. Acceptance checklist (v0.1.0)

- [x] Three MCP tools registered with schemas, descriptions, annotations.
- [x] OpenRouter Image API endpoints used correctly (`/images/models`, `/endpoints`, `/images`).
- [x] Model filtering and endpoint/pricing inspection work; unavailable model flagged.
- [x] Generation supports prompt, sizing, formats, references, provider routing; saves files; returns paths/cost.
- [x] Project `.env` auto-load works with explicit env precedence, custom path/disable option, tests, and docs; test suite remains hermetic.
- [x] Security constraints (key handling, reference roots, filename safety) enforced and tested.
- [x] Errors actionable; no paid call on failed preflight.
- [x] Tests, typecheck, build pass.
- [x] OpenCode connectivity verified using project `.env` key config; README/PRD complete.
