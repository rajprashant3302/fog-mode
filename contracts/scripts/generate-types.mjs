// Generates TypeScript types from the JSON Schemas into src/generated/.
// Run `npm run generate` after changing a schema, and commit the result. CI fails if they differ.
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compile } from "json-schema-to-typescript";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outDir = path.join(root, "src", "generated");

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

for (const folder of ["events", "data"]) {
  const dir = path.join(root, folder);
  for (const file of (await readdir(dir)).filter((name) => name.endsWith(".schema.json")).sort()) {
    const schema = JSON.parse(await readFile(path.join(dir, file), "utf8"));
    const source = await compile(schema, schema.title, {
      cwd: dir,
      additionalProperties: false,
      strictIndexSignatures: true,
      // Plain arrays, not tuple unions, for bounded arrays such as legs (2 to 4).
      maxItems: -1,
      bannerComment: `/* Generated from contracts/${folder}/${file} by \`npm run generate\`. Do not edit. */`,
      style: { printWidth: 100, singleQuote: false, semi: true },
    });
    const name = file.replace(".schema.json", ".ts");
    await writeFile(path.join(outDir, name), source);
    console.log(`contracts/src/generated/${name}`);
  }
}
