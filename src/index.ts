#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig } from './config.js';
import { loadProjectEnvFile } from './env.js';
import { errorMessage } from './errors.js';
import { OpenRouterClient } from './openrouter.js';
import { createImagenServer } from './server.js';

async function main(): Promise<void> {
  loadProjectEnvFile();
  const config = loadConfig();
  const client = new OpenRouterClient({
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    timeoutMs: config.timeoutMs,
    modelCacheTtlMs: config.modelCacheTtlMs,
  });
  const server = createImagenServer({ config, client });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error: unknown) => {
  console.error(`[imagen-mcp] fatal: ${errorMessage(error)}`);
  process.exit(1);
});
