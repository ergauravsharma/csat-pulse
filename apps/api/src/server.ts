/**
 * Entry point: load config, build the app, start listening.
 * Run with `npm run dev` (auto-restarts on save) or `npm start` after a build.
 */
import { loadConfig } from "./config.js";
import { createApp } from "./app.js";

const config = loadConfig(); // fails fast here if the environment is wrong
const app = createApp(config);

const server = app.listen(config.API_PORT, () => {
  console.log(`CSAT Pulse API listening on http://localhost:${config.API_PORT} (${config.NODE_ENV})`);
});

// Stop cleanly on Ctrl+C or when the host restarts us (closes open connections first)
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    console.log(`${signal} received, shutting down...`);
    server.close(() => process.exit(0));
  });
}
