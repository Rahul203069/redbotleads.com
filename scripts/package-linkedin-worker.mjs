import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { builtinModules } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
if (!process.argv[2]) throw new Error("Provide the LinkedIn image build-context directory");
const output = resolve(process.argv[2]);
await mkdir(output, { recursive: true });
const result = await build({
  absWorkingDir: root, entryPoints: ["./worker/linkedin-only.ts"], bundle: true,
  platform: "node", target: "node22", format: "esm", packages: "external", metafile: true,
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  outfile: resolve(output, "linkedin-worker.mjs"),
});
const forbidden = /(?:worker\/(?:twitter-polling|reddit|classification|embedding|xquik|kaito|knowten)\.ts|lib\/openai\.ts)/;
if (Object.keys(result.metafile.inputs).some(path => forbidden.test(path.replaceAll("\\", "/")))) {
  throw new Error("Non-LinkedIn processing code entered the worker bundle");
}
const lock = JSON.parse(await readFile(resolve(root, "package-lock.json"), "utf8"));
const dependencies = {};
for (const artifact of Object.values(result.metafile.outputs)) for (const entry of artifact.imports) {
  if (!entry.external || entry.path.startsWith("node:") || builtinModules.includes(entry.path)) continue;
  const name = entry.path.startsWith("@") ? entry.path.split("/").slice(0, 2).join("/") : entry.path.split("/")[0];
  const version = lock.packages[`node_modules/${name}`]?.version;
  if (!version) throw new Error(`Missing locked runtime dependency: ${name}`);
  dependencies[name] = version;
}
await writeFile(resolve(output, "package.json"), JSON.stringify({ name: "redbot-linkedin-only", version: "1.0.0", private: true, dependencies }, null, 2) + "\n");
await writeFile(resolve(output, "Dockerfile"), await readFile(resolve(root, "deploy/linkedin-only/Dockerfile")));
await writeFile(resolve(output, "bundle-inputs.json"), JSON.stringify(Object.keys(result.metafile.inputs), null, 2));
console.log(`LinkedIn-only image packaged with ${Object.keys(dependencies).length} runtime dependencies`);
