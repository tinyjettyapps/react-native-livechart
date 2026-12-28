#!/usr/bin/env node

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scratchRoot = path.join(root, ".expo");
mkdirSync(scratchRoot, { recursive: true });
const consumerRoot = mkdtempSync(
  path.join(scratchRoot, "bundle-mode-consumer-"),
);

const packageRoot = path.join(
  consumerRoot,
  "node_modules",
  "react-native-livechart",
);
const expoCli = path.join(root, "node_modules", "expo", "bin", "cli");

function run(command, args, cwd = consumerRoot, env = {}) {
  console.log(`$ ${command} ${args.join(" ")}`);
  execFileSync(command, args, {
    cwd,
    env: {
      ...process.env,
      ...env,
      CI: "1",
      EXPO_NO_TELEMETRY: "1",
    },
    stdio: "inherit",
  });
}

function write(relativePath, contents) {
  const target = path.join(consumerRoot, relativePath);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, contents);
}

function findFiles(directory, predicate) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return findFiles(target, predicate);
    }
    return predicate(target) ? [target] : [];
  });
}

/** Bundles one file of the consumer and returns the library's files that are in it. */
function bundledLibraryFiles(entry, { bundleMode, packageExports }) {
  const bundle = path.join(consumerRoot, "embedded.js");
  run(
    process.execPath,
    [
      expoCli,
      "export:embed",
      ...["--platform", "ios"],
      ...["--dev", "false"],
      ...["--entry-file", entry],
      ...["--bundle-output", bundle],
      ...["--sourcemap-output", `${bundle}.map`],
    ],
    consumerRoot,
    {
      NODE_ENV: "production",
      WORKLETS_BUNDLE_MODE: bundleMode ? "1" : "0",
      PACKAGE_EXPORTS: packageExports ? "1" : "0",
    },
  );
  const { sources } = JSON.parse(readFileSync(`${bundle}.map`, "utf8"));
  // Paths start at the consumer's folder.
  const installed = "/node_modules/react-native-livechart/src/";
  return sources
    .filter((source) => source.includes("react-native-livechart/src/"))
    .map((source) => {
      assert.ok(source.startsWith(installed), `${source} is another copy`);
      return source.slice(installed.length);
    });
}

try {
  write(
    "package.json",
    `${JSON.stringify(
      {
        name: "livechart-packed-bundle-mode-smoke",
        version: "1.0.0",
        private: true,
        main: "index.js",
      },
      null,
      2,
    )}\n`,
  );

  run(
    "npm",
    [
      "pack",
      "--workspace",
      "react-native-livechart",
      "--pack-destination",
      consumerRoot,
    ],
    root,
  );

  const tarballs = readdirSync(consumerRoot).filter((name) =>
    name.endsWith(".tgz"),
  );
  assert.equal(tarballs.length, 1, "expected one packed library tarball");
  const tarball = path.join(consumerRoot, tarballs[0]);

  run("npm", [
    "install",
    "--ignore-scripts",
    "--legacy-peer-deps",
    "--no-audit",
    "--no-fund",
    "--no-package-lock",
    "--no-save",
    tarball,
  ]);

  const rootManifest = JSON.parse(
    readFileSync(path.join(root, "package.json"), "utf8"),
  );
  write(
    "package.json",
    `${JSON.stringify(
      {
        name: "livechart-packed-bundle-mode-smoke",
        version: "1.0.0",
        private: true,
        main: "index.js",
        dependencies: {
          ...rootManifest.dependencies,
          "react-native-livechart": `file:${tarball}`,
        },
      },
      null,
      2,
    )}\n`,
  );

  write(
    "app.json",
    `${JSON.stringify(
      {
        expo: {
          name: "LiveChart Bundle Mode Smoke",
          slug: "livechart-bundle-mode-smoke",
          version: "1.0.0",
          platforms: ["ios"],
          ios: {
            bundleIdentifier: "com.brandtnewlabs.livechart-bundle-mode-smoke",
          },
        },
      },
      null,
      2,
    )}\n`,
  );

  write(
    "babel.config.js",
    `module.exports = function (api) {
  api.cache(true);
  const bundleMode = process.env.WORKLETS_BUNDLE_MODE !== "0";
  return {
    presets: ["babel-preset-expo"],
    plugins: [
      [
        "react-native-worklets/plugin",
        bundleMode ? { bundleMode: true, strictGlobal: true } : {},
      ],
    ],
  };
};
`,
  );

  write(
    "metro.config.js",
    `const { getDefaultConfig } = require("expo/metro-config");
const {
  getBundleModeMetroConfig,
} = require("react-native-worklets/bundleMode");

const config = getDefaultConfig(__dirname);
const bundleMode = process.env.WORKLETS_BUNDLE_MODE !== "0";
config.cacheVersion = bundleMode ? "bundle-mode" : "eval-mode";
config.resolver.unstable_enablePackageExports = process.env.PACKAGE_EXPORTS !== "0";
module.exports = bundleMode ? getBundleModeMetroConfig(config) : config;
`,
  );

  write(
    "index.js",
    `import React from "react";
import { View } from "react-native";
import { registerRootComponent } from "expo";
import { useSharedValue } from "react-native-reanimated";
import { LiveChart } from "react-native-livechart";

function App() {
  const data = useSharedValue([
    { timestamp: 0, value: 100 },
    { timestamp: 1, value: 101 },
  ]);
  const value = useSharedValue(101);

  return (
    <View style={{ flex: 1 }}>
      <LiveChart data={data} value={value} />
    </View>
  );
}

registerRootComponent(App);
`,
  );

  const installedManifest = JSON.parse(
    readFileSync(path.join(packageRoot, "package.json"), "utf8"),
  );
  assert.equal(
    installedManifest.exports["."]["react-native"],
    "./src/index.ts",
    "packed package must expose source to the consumer Babel pipeline",
  );
  assert.match(
    readFileSync(path.join(packageRoot, "README.md"), "utf8"),
    /Optional: Worklets Bundle Mode/,
    "packed package must include the Bundle Mode consumer setup",
  );

  run(process.execPath, [
    expoCli,
    "export",
    "--platform",
    "ios",
    "--clear",
    "--output-dir",
    path.join(consumerRoot, "dist"),
  ]);

  const outputRoot = path.join(consumerRoot, "dist");
  const bundles = findFiles(
    outputRoot,
    (file) =>
      statSync(file).size > 0 &&
      (file.endsWith(".hbc") || file.endsWith(".js")),
  );
  assert.ok(bundles.length > 0, "expected a non-empty exported iOS bundle");

  console.log(
    `Packed consumer Bundle Mode export passed (${bundles.length} bundle artifact(s)).`,
  );

  // The separate imports, from the installed package.
  write(
    "series-only.tsx",
    `import React from "react";
import { AppRegistry } from "react-native";
import type { SeriesConfig } from "react-native-livechart";
import { LiveChartSeries } from "react-native-livechart/series";
import { formatValue } from "react-native-livechart/utils";
import { useSharedValue } from "react-native-reanimated";

function App() {
  const series = useSharedValue<SeriesConfig[]>([]);
  return <LiveChartSeries series={series} formatValue={formatValue} />;
}

AppRegistry.registerComponent("main", () => App);
`,
  );
  write(
    "mixed.tsx",
    `import React from "react";
import { AppRegistry } from "react-native";
import { MovingAverage, type LiveChartPoint } from "react-native-livechart";
import { LiveChart } from "react-native-livechart/chart";
import { TrendLine } from "react-native-livechart/drawings";
import { Rsi } from "react-native-livechart/indicators";
import { useSharedValue } from "react-native-reanimated";

function App() {
  const data = useSharedValue<LiveChartPoint[]>([]);
  const value = useSharedValue(0);
  return (
    <LiveChart data={data} value={value}>
      <MovingAverage />
      <Rsi />
      <TrendLine />
      {/* @ts-expect-error the props are really checked */}
      <Rsi period="14" />
    </LiveChart>
  );
}

AppRegistry.registerComponent("main", () => App);
`,
  );

  for (const moduleResolution of ["bundler", "node10"]) {
    write(
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          module: "esnext",
          moduleResolution,
          ignoreDeprecations: "6.0",
          target: "es2022",
          jsx: "react-jsx",
          strict: true,
          skipLibCheck: true,
          noEmit: true,
          types: [],
        },
        files: ["series-only.tsx", "mixed.tsx"],
      }),
    );
    const tsc = path.join(root, "node_modules", "typescript", "bin", "tsc");
    run(process.execPath, [tsc, "--project", consumerRoot]);
    // This folder is inside the repo, so a missing file could be found in packages/ instead.
    const read = execFileSync(
      process.execPath,
      [tsc, "--project", consumerRoot, "--listFilesOnly"],
      { encoding: "utf8" },
    ).split("\n");
    for (const name of ["index", "chart", "series", "indicators", "drawings", "utils"]) {
      const types = path.join(packageRoot, "dist", `${name}.d.ts`);
      assert.ok(read.includes(types), `${types} is not used`);
    }
    console.log(`Separate imports have types with "${moduleResolution}".`);
  }

  const bundled = [
    { bundleMode: false, packageExports: true },
    { bundleMode: true, packageExports: true },
    { bundleMode: false, packageExports: false },
  ].map((mode) => {
    const seriesOnly = bundledLibraryFiles("series-only.tsx", mode);
    assert.ok(seriesOnly.includes("components/LiveChartSeries.tsx"));
    for (const file of ["index.ts", "components/LiveChart.tsx"]) {
      assert.ok(!seriesOnly.includes(file), `a series-only app contains ${file}`);
    }
    const mixed = bundledLibraryFiles("mixed.tsx", mode);
    assert.equal(new Set(mixed).size, mixed.length, "a file is bundled twice");
    for (const file of ["index.ts", "chart.ts", "drawings.ts", "indicators.ts"]) {
      assert.ok(mixed.includes(file), `the bundle lacks ${file}`);
    }
    console.log(
      `Separate imports bundle with ${JSON.stringify(mode)}: ${seriesOnly.length} files for a series-only app, ${mixed.length} for all.`,
    );
    return { seriesOnly: seriesOnly.sort(), mixed: mixed.sort() };
  });
  assert.deepEqual(bundled[1], bundled[0], "Bundle Mode bundles other files");
  assert.deepEqual(bundled[2], bundled[0], "package exports lead to other files");

  // Metro takes the folders even with package exports on. Without them only `exports` is left.
  for (const name of ["chart", "series", "indicators", "drawings", "utils"]) {
    rmSync(path.join(packageRoot, name), { recursive: true });
  }
  const mode = { bundleMode: false, packageExports: true };
  assert.deepEqual(
    bundledLibraryFiles("mixed.tsx", mode).sort(),
    bundled[0].mixed,
    "`exports` leads to other files than the folders",
  );
  assert.deepEqual(
    bundledLibraryFiles("series-only.tsx", mode).sort(),
    bundled[0].seriesOnly,
    "`exports` leads to other files than the folders",
  );
  console.log("Separate imports bundle through `exports` alone.");
} finally {
  rmSync(consumerRoot, { recursive: true, force: true });
}
