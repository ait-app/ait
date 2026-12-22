import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = resolve(packageRoot, "codegen/ws-outbound.compile.ts");
const runtimeSchemaMetadata = resolve(packageRoot, "src/validation/ws-outbound-schema-metadata.ts");
const output = resolve(packageRoot, "src/generated/validation/ws-outbound.aot.ts");

const require = createRequire(import.meta.url);
const zodAotEntry = require.resolve("zod-aot");
const zodAotRoot = resolve(dirname(zodAotEntry), "..");
const emitterPath = resolve(zodAotRoot, "dist/cli/emitter.js");
const discriminatedUnionPath = resolve(
  zodAotRoot,
  "dist/core/codegen/schemas/discriminated-union.js",
);

const slowPathPath = resolve(zodAotRoot, "dist/core/codegen/slow-path.js");
const fallbackPath = resolve(zodAotRoot, "dist/core/extract/fallback.js");
const defaultExtractorPath = resolve(zodAotRoot, "dist/core/extract/extractors/default.js");

async function ensureZodAotRuntimeImportExtensionPatch() {
  const emitter = await readFile(emitterPath, "utf8");
  if (emitter.includes('sourceRelPath.endsWith(".js")')) {
    return;
  }

  const before = 'let importPath = sourceRelPath.replace(/\\.[cm]?[jt]sx?$/, "");';
  const after =
    'let importPath = sourceRelPath.endsWith(".js")\n        ? sourceRelPath\n        : sourceRelPath.replace(/\\.[cm]?[jt]sx?$/, "");';
  if (!emitter.includes(before)) {
    throw new Error("zod-aot emitter shape changed; update the runtime import extension patch");
  }
  await writeFile(emitterPath, emitter.replace(before, after));
}

async function ensureZodAotDiscriminatedUnionOutputPatch() {
  let discriminatedUnionEmitter = await readFile(discriminatedUnionPath, "utf8");
  if (
    discriminatedUnionEmitter.includes(
      "const needsOutputPropagation = ir.options.some(hasMutation);",
    )
  ) {
    return;
  }

  const importBefore = 'import { escapeString } from "../context.js";';
  const importAfter = 'import { escapeString, hasMutation } from "../context.js";';
  const outputFlagBefore = "const discKey = escapeString(ir.discriminator);\n    let code = emit `";
  const outputFlagAfter =
    "const discKey = escapeString(ir.discriminator);\n    const needsOutputPropagation = ir.options.some(hasMutation);\n    let code = emit `";
  const propagationBefore =
    "        ${g.visit(option, { input: objVar, output: objVar })}\n        break;`;";
  const propagationAfter =
    '        ${g.visit(option, { input: objVar, output: objVar })}\n        ${needsOutputPropagation ? `${g.output}=${objVar};` : ""}\n        break;`;';

  if (
    !discriminatedUnionEmitter.includes(importBefore) ||
    !discriminatedUnionEmitter.includes(outputFlagBefore) ||
    !discriminatedUnionEmitter.includes(propagationBefore)
  ) {
    throw new Error("zod-aot discriminated-union emitter shape changed; update the output patch");
  }

  discriminatedUnionEmitter = discriminatedUnionEmitter
    .replace(importBefore, importAfter)
    .replace(outputFlagBefore, outputFlagAfter)
    .replace(propagationBefore, propagationAfter);
  await writeFile(discriminatedUnionPath, discriminatedUnionEmitter);
}

// zod-aot inlines every nested schema into one function. For the outbound union that is a
// 6 MB function, which V8 recompiles for about 600 ms on a background thread whenever a new
// message type arrives; the UI thread cannot finish a garbage collection until it is done.
// Emit each larger object and union once, as its own function, and call it where it is used.
async function ensureZodAotSharedFunctionPatch() {
  const emitter = await readFile(slowPathPath, "utf8");
  if (emitter.includes("function sharedValidator(")) {
    return;
  }

  const before = `    // biome-ignore lint/suspicious/noExplicitAny: registry dispatch requires type erasure at call site
    return gen(ir, g);
}`;
  const after = `    if (!SHARED_TYPES.has(ir.type) || g.path === "[]") return gen(ir, g);
    const shared = sharedValidator(gen, ir, g.ctx);
    if (shared === null) return gen(ir, g);
    const call = \`\${shared}(\${g.input},\${g.path},\${g.issues})\`;
    // Assigning the result of a read-only check would add missing keys to the caller's message.
    return hasMutation(ir) ? \`\${g.output}=\${call};\\n\` : \`\${call};\\n\`;
}
const SHARED_TYPES = new Set(["object", "discriminatedUnion", "union"]);
const SHARED_MIN_LENGTH = 400;
function sharedValidator(gen, ir, ctx) {
    ctx.shared ??= new Map();
    const key = JSON.stringify(ir, (_name, value) =>
        value === undefined || typeof value === "bigint" || (typeof value === "number" && !Number.isFinite(value))
            ? \`\${typeof value}:\${value}\`
            : value);
    if (ctx.shared.has(key)) return ctx.shared.get(key);
    const body = gen(ir, createSlowGen("__v", "__v", "__p", "__i", ctx));
    if (body.length < SHARED_MIN_LENGTH) {
        ctx.shared.set(key, null);
        return null;
    }
    const name = emitTemp(ctx, "fn");
    ctx.preamble.push(\`function \${name}(__v,__p,__i){\${body}return __v;}\`);
    ctx.shared.set(key, name);
    return name;
}`;
  const importBefore = 'import { emitRegex, emitSet, emitTemp } from "./context.js";';
  const importAfter = 'import { emitRegex, emitSet, emitTemp, hasMutation } from "./context.js";';
  if (!emitter.includes(before) || !emitter.includes(importBefore)) {
    throw new Error("zod-aot slow-path emitter shape changed; update the shared function patch");
  }
  await writeFile(
    slowPathPath,
    emitter.replace(importBefore, importAfter).replace(before, () => after),
  );
}

// A schema reached through several paths must keep one reference index, or two copies of the
// same object never compare equal and cannot share a function.
async function ensureZodAotSharedReferencePatch() {
  const patches = [
    {
      path: fallbackPath,
      before: `        const refIndex = refs.length;
        refs.push({ schema: zodSchema, accessPath });`,
      after: `        const known = refs.findIndex((ref) => ref.schema === zodSchema);
        const refIndex = known === -1 ? refs.length : known;
        if (known === -1) refs.push({ schema: zodSchema, accessPath });`,
    },
    {
      path: defaultExtractorPath,
      before: `        const refIndex = ctx.refs.length;
        ctx.refs.push({ schema: ctx.schema, accessPath: ctx.path });`,
      after: `        const known = ctx.refs.findIndex((ref) => ref.schema === ctx.schema);
        const refIndex = known === -1 ? ctx.refs.length : known;
        if (known === -1) ctx.refs.push({ schema: ctx.schema, accessPath: ctx.path });`,
    },
  ];
  await Promise.all(
    patches.map(async (patch) => {
      const extractor = await readFile(patch.path, "utf8");
      if (extractor.includes(patch.after)) return;
      if (!extractor.includes(patch.before)) {
        throw new Error(
          "zod-aot reference extractor shape changed; update the shared reference patch",
        );
      }
      await writeFile(
        patch.path,
        extractor.replace(patch.before, () => patch.after),
      );
    }),
  );
}

await Promise.all([
  ensureZodAotSharedFunctionPatch(),
  ensureZodAotSharedReferencePatch(),
  ensureZodAotRuntimeImportExtensionPatch(),
  ensureZodAotDiscriminatedUnionOutputPatch(),
]);

const [{ discoverSchemas }, { compileSchemas }, { generateCompiledFileContent }] =
  await Promise.all([
    import(pathToFileURL(resolve(zodAotRoot, "dist/discovery.js")).href),
    import(pathToFileURL(resolve(zodAotRoot, "dist/core/pipeline.js")).href),
    import(pathToFileURL(resolve(zodAotRoot, "dist/cli/emitter.js")).href),
  ]);

const schemas = await discoverSchemas(source, { cacheBust: true });
if (schemas.length === 0) {
  throw new Error(`No zod-aot compile() exports found in ${relative(packageRoot, source)}`);
}

const compiled = compileSchemas(schemas, { mode: "inline" });
const runtimeImportPath = relative(dirname(output), runtimeSchemaMetadata)
  .replace(/\.[cm]?[jt]sx?$/, ".js")
  .split(sep)
  .join("/");
const content = generateCompiledFileContent(compiled, runtimeImportPath, {
  zodCompat: false,
}).replace(
  "// AUTO-GENERATED by zod-aot — DO NOT EDIT",
  "// @ts-nocheck\n// AUTO-GENERATED by zod-aot — DO NOT EDIT",
);

await mkdir(dirname(output), { recursive: true });
await writeFile(output, content);

console.info(
  `generated ${relative(packageRoot, output)} from ${relative(packageRoot, source)} (${schemas
    .map((schema) => schema.exportName)
    .join(", ")})`,
);
