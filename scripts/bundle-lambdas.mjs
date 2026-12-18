// Bundles every src/handlers/<name>.ts of the service in the current folder into
// dist/<name>/index.js: one self-contained file per Lambda, which template.yaml points at.
//
// Run through the service's build script: npm run build -w @fogmode/ingest
// The AWS SDK v3 is left out because the Node.js Lambda runtime already provides it.
import { readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";

const serviceDir = process.cwd();
const handlersDir = path.join(serviceDir, "src", "handlers");
const outDir = path.join(serviceDir, "dist");

const handlers = (await readdir(handlersDir)).filter(
  (file) => file.endsWith(".ts") && !file.endsWith(".test.ts"),
);
if (handlers.length === 0) {
  throw new Error(`No handlers found in ${handlersDir}`);
}

await rm(outDir, { recursive: true, force: true });

await Promise.all(
  handlers.map(async (file) => {
    const functionDir = path.join(outDir, path.basename(file, ".ts"));
    await build({
      entryPoints: [path.join(handlersDir, file)],
      outfile: path.join(functionDir, "index.js"),
      bundle: true,
      platform: "node",
      target: "node22",
      format: "cjs",
      minify: true,
      sourcemap: true,
      legalComments: "none",
      external: ["@aws-sdk/*"],
      logLevel: "warning",
    });
    // The service's package.json says "type": "module". This marks the bundle as CommonJS, so it
    // loads the same in Lambda, in `sam local invoke` and in Node on your machine.
    await writeFile(path.join(functionDir, "package.json"), '{ "type": "commonjs" }\n');
  }),
);

console.log(`${path.basename(serviceDir)}: bundled ${handlers.length} handlers into dist/`);
