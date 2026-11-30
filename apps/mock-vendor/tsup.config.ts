// Production build: bundles src/server.ts into dist/server.js
import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/server.ts"],
  format: ["esm"],
  target: "node22",
  clean: true,
  // Our workspace packages are .ts source, so they go INTO the bundle
  noExternal: ["@csat-pulse/shared", "@csat-pulse/fake-data"],
});
