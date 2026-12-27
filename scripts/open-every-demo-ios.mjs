// What `open-every-demo.mjs` does on Android, on an iPhone simulator. Needs Xcode and CocoaPods.
//
//   node scripts/open-every-demo-ios.mjs <LiveChart.app> [folder for screenshots] [screen ...]
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

const [app, folderName = "screens", ...only] = process.argv.slice(2);
if (!app) throw new Error("Usage: open-every-demo-ios.mjs <LiveChart.app> [folder] [screen ...]");
const root = new URL("..", import.meta.url).pathname;
const { scheme, ios } = JSON.parse(readFileSync(join(root, "app.json"), "utf8")).expo;
const folder = resolve(folderName);
mkdirSync(folder, { recursive: true });

const run = (command, ...args) => execFileSync(command, args, { maxBuffer: 1 << 28 }).toString();
const simctl = (...args) => run("xcrun", "simctl", ...args);

const screens = ["demo", "showcase"]
  .flatMap((group) =>
    readdirSync(join(root, "app", group))
      .filter((file) => file.endsWith(".tsx") && !file.startsWith("_"))
      .map((file) => `${group}/${file.replace(".tsx", "")}`),
  )
  .filter((screen) => only.length === 0 || only.some((name) => screen.endsWith(name)));

const phone = Object.entries(JSON.parse(simctl("list", "devices", "available", "-j")).devices)
  .filter(([runtime]) => runtime.includes("iOS"))
  .flatMap(([runtime, devices]) => devices.map((device) => ({ ...device, runtime })))
  .filter(({ name }) => /^iPhone \d+( Pro)?$/.test(name))
  .sort((a, b) => a.runtime.localeCompare(b.runtime, "en", { numeric: true }) || a.name.localeCompare(b.name, "en", { numeric: true }))
  .at(-1);
console.log(`${phone.name}, ${phone.runtime.split(".").at(-1)}`);
simctl("bootstatus", phone.udid, "-b");
simctl("install", phone.udid, app);

const work = mkdtempSync(join(tmpdir(), "demo-check-"));
run("ruby", join(root, "scripts/ios-demo-check/make-project.rb"), work);
const from = Date.now();
const test = spawnSync(
  "xcodebuild",
  ["test", "-project", join(work, "DemoCheck.xcodeproj"), "-scheme", "DemoCheck", "-destination", `id=${phone.udid}`,
    "-derivedDataPath", join(work, "build"), "-parallel-testing-enabled", "NO"],
  {
    maxBuffer: 1 << 28,
    // xcodebuild hands what starts with TEST_RUNNER_ to the test, without that.
    env: {
      ...process.env,
      TEST_RUNNER_DEMO_APP: ios.bundleIdentifier,
      TEST_RUNNER_DEMO_SCHEME: scheme,
      TEST_RUNNER_DEMO_FOLDER: folder,
      TEST_RUNNER_DEMO_SCREENS: screens.join(","),
      TEST_RUNNER_DEMO_BLANK_BYTES: "60000",
    },
  },
);
writeFileSync(join(folder, "xcodebuild.log"), Buffer.concat([test.stdout, test.stderr]));

const results = join(folder, "results.txt");
const seen = existsSync(results)
  ? readFileSync(results, "utf8").trim().split("\n").filter(Boolean).map((line) => line.split("\t"))
  : [];

/** By the time they happened: why the app ended, and the errors of its own code that it lived on with. */
const events = [];
const reports = join(homedir(), "Library/Logs/DiagnosticReports");
for (const file of existsSync(reports) ? readdirSync(reports) : []) {
  const path = join(reports, file);
  if (!file.startsWith(basename(app, ".app")) || !file.endsWith(".ips") || statSync(path).mtimeMs < from) continue;
  const text = readFileSync(path, "utf8");
  writeFileSync(join(folder, file), text);
  const report = JSON.parse(text.slice(text.indexOf("\n")));
  const frames = report.threads.find((thread) => thread.triggered)?.frames ?? [];
  events.push({
    at: Date.parse(report.captureTime.replace(/^(\S+) (\S+?)(\.\d+)? ([+-]\d\d)(\d\d)$/, "$1T$2$4:$5")),
    text: [
      `${report.exception?.type} ${report.exception?.signal ?? ""} ${JSON.stringify(report.asi ?? {})}`,
      ...frames.slice(0, 15).map((frame) => `  ${frame.symbol ?? "?"} (${report.usedImages[frame.imageIndex]?.name})`),
    ].join("\n    "),
  });
}
const log = simctl("spawn", phone.udid, "log", "show", "--style", "ndjson", "--start", `@${Math.floor(from / 1000)}`,
  "--predicate", 'subsystem == "com.facebook.react.log" AND messageType >= 16');
writeFileSync(join(folder, "react-native-errors.ndjson"), log);
for (const line of log.split("\n").filter((text) => text.includes('"eventMessage"'))) {
  const { timestamp, eventMessage } = JSON.parse(line);
  events.push({
    at: Date.parse(timestamp.replace(/^(\S+) (\S+?)(\.\d+)?([+-]\d\d)(\d\d)$/, "$1T$2$4:$5")),
    text: `reported: ${eventMessage.slice(0, 600)}`,
  });
}

const failed = [];
for (const [i, screen] of screens.entries()) {
  const [name, start, problem] = seen[i] ?? [];
  const end = seen[i + 1]?.[1] ?? Infinity;
  const its = events.filter(({ at }) => at >= Math.floor(start) * 1000 && at < Math.floor(end) * 1000).map(({ text }) => text);
  const why = name !== screen ? "was not tried" : problem || (its.length > 0 ? "had an error" : "");
  console.log([`${why ? "FAIL" : "ok  "} ${screen}${why ? `: ${why}` : ""}`, ...its].join("\n    "));
  if (why) failed.push(screen);
}
console.log(`\n${screens.length - failed.length} of ${screens.length} screens work`);
if (test.status !== 0) console.log(test.stdout.toString().split("\n").filter(Boolean).slice(-60).join("\n"));
if (screens.length === 0 || failed.length > 0 || test.status !== 0) {
  if (failed.length > 0) console.log(`Not working: ${failed.join(", ")}`);
  process.exit(1);
}
