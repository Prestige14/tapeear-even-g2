import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { serve } from '@hono/node-server';
import { createTapeEarApp } from './app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const port = Number(process.env.PORT || 8787);
const runtime = createTapeEarApp({ enableExternalNetwork: true });

const server = serve(
  {
    fetch: runtime.app.fetch,
    port,
  },
  (info) => {
    console.log(`[TapeEar Server] Listening on http://localhost:${info.port}`);
    console.log(`[TapeEar Server] Setup & Diagnostics: http://localhost:${info.port}/setup`);
    console.log(`[TapeEar Server] Execution Venue: ${runtime.execution.getVenue()}`);
    console.log(`[TapeEar Server] Pair Code: ${runtime.store.getPairCode()}`);
  }
);

const shutdown = () => {
  runtime.stop();
  server.close();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
