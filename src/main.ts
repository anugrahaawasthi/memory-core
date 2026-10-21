#!/usr/bin/env node
import { serveStdio, serveHttp } from "./index.js";

if (process.env.MEMORY_HTTP_PORT) {
  serveHttp();
} else {
  await serveStdio();
}
