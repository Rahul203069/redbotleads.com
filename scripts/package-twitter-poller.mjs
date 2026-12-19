import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { builtinModules } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const target = process.argv[2];
if (!target) throw new Error("Provide a directory for the Twitter poller build context.");
const output = resolve(target);
await mkdir(output, { recursive: true });

const result = await build({
  absWorkingDir: root,
  entryPoints: ["./worker/twitter-polling.ts"],
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  packages: "external",
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  metafile: true,
  outfile: resolve(output, "twitter-poller.mjs"),
});

const rootLock = JSON.parse(await readFile(resolve(root, "package-lock.json"), "utf8"));
const builtins = new Set(builtinModules);
const dependencies = {};
for (const artifact of Object.values(result.metafile.outputs)) {
  for (const entry of artifact.imports) {
    if (!entry.external || entry.path.startsWith("node:") || builtins.has(entry.path)) continue;
    const segments = entry.path.split("/");
    const name = entry.path.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0];
    const version = rootLock.packages[`node_modules/${name}`]?.version;
    if (!version) throw new Error(`No locked package version for ${entry.path}`);
    dependencies[name] = version;
  }
}
// Runtime connection probes use the same drivers as the app.
for (const name of ["pg", "ioredis"]) dependencies[name] = rootLock.packages[`node_modules/${name}`].version;
await writeFile(resolve(output, "package.json"), JSON.stringify({
  name: "redbot-twitter-poller",
  version: "1.0.0",
  private: true,
  dependencies: Object.fromEntries(Object.entries(dependencies).sort(([left], [right]) => left.localeCompare(right))),
}, null, 2) + "\n");
await writeFile(resolve(output, "Dockerfile"), await readFile(resolve(root, "deploy/twitter-poller/Dockerfile")));
await writeFile(resolve(output, "check-connections.mjs"), await readFile(resolve(root, "deploy/twitter-poller/check-connections.mjs")));
console.log(`Packaged Twitter poller only with ${Object.keys(dependencies).length} runtime dependencies.`);
