// Production build for the API: bundles src/server.ts into dist/server.js.
import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/server.ts"],
  format: ["esm"],
  target: "node22",
  clean: true, // empty dist/ before each build
  // @csat-pulse/shared is plain .ts source (not published to npm), so it must
  // be bundled INTO the output; other packages stay in node_modules as usual
  noExternal: ["@csat-pulse/shared"],
});
