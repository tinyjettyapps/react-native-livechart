/**
 * Finds worklets that crash on a phone but work in Jest and in a browser, where they run
 * as ordinary functions. Compiles each file as the Android app does and reads the result.
 * A phone rebuilds a worklet from its text plus the names it captured, so:
 *
 * - It can only call other worklets. The React Compiler moves a small callback out of a
 *   worklet written inside a component or hook (`list.get().map((item) => item.price)`),
 *   and the moved function is not one. Use a loop, or a worklet at the top of the file.
 * - A captured name is unpacked in the function's body, so a default argument can't use
 *   it (`rows = NONE`). Use a literal, or `rows ??= NONE` in the body.
 *
 * node scripts/check-worklets.mjs [file or directory...]
 */
import { execFile } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import babel from "@babel/core";

const { parseSync, transformSync, traverse, types: t } = babel;
const SCRIPT = fileURLToPath(import.meta.url);
const ROOT = resolve(SCRIPT, "../..");
const EVERYTHING = ["packages/react-native-livechart/src", "app", "demo-lib", "sim"];
/** Array methods that call the function they are given. */
const CALLS_ITS_ARGUMENT = /^(map|filter|forEach|find|findIndex|some|every|flatMap|reduce|sort)$/;

function sourceFiles(path) {
  if (statSync(path).isFile()) return [path];
  return readdirSync(path)
    .flatMap((name) => sourceFiles(join(path, name)))
    .filter((file) => /\.tsx?$/.test(file) && !file.endsWith(".d.ts"));
}

const asFile = (expression) => t.file(t.program([t.expressionStatement(expression)]));

function outsideNames(expression) {
  let names = [];
  traverse(asFile(expression), {
    Program(path) {
      names = Object.keys(path.scope.globals);
    },
  });
  return names;
}

function calledNames(expression) {
  const names = new Set();
  traverse(asFile(expression), {
    CallExpression({ node: { callee, arguments: args } }) {
      if (t.isIdentifier(callee)) names.add(callee.name);
      const callsArguments = CALLS_ITS_ARGUMENT.test(callee.property?.name);
      const runsOnJS = /^(scheduleOnRN|runOnJS)$/.test(callee.name);
      for (const arg of args) {
        if (!t.isIdentifier(arg)) continue;
        // The React Compiler names the callbacks it moves `_temp`, `_temp2`...
        if (callsArguments || (!runsOnJS && /^_temp\d*$/.test(arg.name))) names.add(arg.name);
      }
    },
  });
  return names;
}

/** The text each worklet is rebuilt from, by the name of the constant that holds it. */
function workletTexts(ast) {
  const texts = new Map();
  traverse(ast, {
    VariableDeclarator({ node: { id, init } }) {
      if (!id.name?.endsWith("_init_data")) return;
      const code = init.properties.find(({ key }) => key.name === "code");
      if (code) texts.set(id.name, code.value.value);
    },
  });
  return texts;
}

function check(file) {
  const source = readFileSync(file, "utf8");
  if (!/worklet|reanimated|gesture/.test(source)) return { count: 0, problems: [] };
  const { ast } = transformSync(source, {
    filename: file,
    cwd: ROOT,
    ast: true,
    code: false,
    caller: {
      name: "metro", bundler: "metro", platform: "android", engine: "hermes",
      isDev: false, supportsReactCompiler: true, supportsStaticESM: true,
    },
  });
  const texts = workletTexts(ast);
  const problems = [];
  let count = 0;
  traverse(ast, {
    AssignmentExpression(path) {
      const { left, right } = path.node;
      if (left.property?.name !== "__closure" || !t.isObjectExpression(right)) return;
      const factory = path.getFunctionParent();
      const received = factory?.node.params[0]?.properties?.map(({ key }) => key.name) ?? [];
      const text = texts.get(received.find((name) => name.endsWith("_init_data")));
      if (text === undefined) return;
      count++;
      const worklet = parseSync(`(${text})`, { configFile: false, babelrc: false }).program.body[0].expression;
      const captured = new Set(right.properties.map(({ key }) => key.name));
      const say = (what) => problems.push(`${relative(ROOT, file)}: ${left.object.name} ${what}`);
      for (const name of outsideNames(t.arrowFunctionExpression(worklet.params, t.blockStatement([])))) {
        if (captured.has(name)) say(`uses ${name} as a default argument`);
      }
      for (const name of calledNames(worklet)) {
        if (!captured.has(name)) continue;
        const binding = factory.parentPath.scope.getBinding(name)?.path.node;
        if (t.isFunction(binding) || t.isFunction(binding?.init)) say(`calls ${name}, which is not a worklet`);
      }
    },
  });
  return { count, problems };
}

function report(count, problems) {
  if (problems.length > 0) console.error(problems.join("\n"));
  console.log(`${count} worklets checked, ${problems.length} would crash on a phone`);
  process.exitCode = problems.length > 0 ? 1 : 0;
}

const [flag, ...rest] = process.argv.slice(2);
if (flag === "--part") {
  const results = rest.map(check);
  console.log(JSON.stringify(results));
} else {
  const paths = process.argv.length > 2 ? process.argv.slice(2) : EVERYTHING.map((path) => join(ROOT, path));
  const files = paths.flatMap((path) => sourceFiles(resolve(path)));
  const parts = Array.from({ length: Math.min(files.length, availableParallelism(), 4) }, () => []);
  files.forEach((file, i) => parts[i % parts.length].push(file));
  const results = await Promise.all(
    parts.map((part) => new Promise((done, fail) => {
      execFile(process.execPath, [SCRIPT, "--part", ...part], { maxBuffer: 1e8 }, (error, stdout) =>
        error ? fail(error) : done(JSON.parse(stdout)),
      );
    })),
  );
  const all = results.flat();
  report(all.reduce((sum, { count }) => sum + count, 0), all.flatMap(({ problems }) => problems));
}
