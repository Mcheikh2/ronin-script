/**
 * Release: build from the committed source and write the release artifacts into one folder.
 *
 *   npm run release                         writes release/ (git-ignored)
 *   npm run release -- --out <dir>          writes <dir>
 *   npm run release -- --allow-dirty        builds even if tracked files have uncommitted changes
 *
 * Artifacts:
 *   ronin-script-<version>.tgz                  the library as an npm package archive (npm pack)
 *   ronin-script-playground-<version>.tar.gz    the playground site with its server, fonts and licences
 *   LICENSE, THIRD_PARTY_NOTICES.md             beside the archives (also inside both)
 *   SHA256SUMS.txt                              checksums of every file above
 *   BUILD.txt                                   commit, date, exact command, tool versions
 *
 * The output folder is reserved for these files: anything else found there is reported and left alone,
 * and earlier artifacts with these names are replaced.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const args = process.argv.slice(2);
const outArg = args.includes("--out") ? args[args.indexOf("--out") + 1] : "release";
if (outArg === undefined || outArg.startsWith("--")) throw new Error("--out needs a folder");
const out = resolve(root, outArg);
const allowDirty = args.includes("--allow-dirty");

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name: string; version: string };
const libName = `${pkg.name}-${pkg.version}.tgz`;
const siteDir = `${pkg.name}-playground-${pkg.version}`;
const siteName = `${siteDir}.tar.gz`;
const owned = new Set([libName, siteName, "LICENSE", "THIRD_PARTY_NOTICES.md", "SHA256SUMS.txt", "BUILD.txt"]);

function git(gitArgs: string[]): string {
  return execFileSync("git", gitArgs, { cwd: root, encoding: "utf8" }).trim();
}

/** npm's own command-line script, run with this Node (no shell, so paths with spaces are safe). */
function npmCli(): string {
  const candidates = [
    process.env.npm_execpath,
    join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"),
    join(dirname(process.execPath), "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
  ];
  for (const c of candidates) if (c !== undefined && c.endsWith(".js") && existsSync(c)) return c;
  throw new Error("could not find npm's npm-cli.js; run this through `npm run release`");
}

function sha256(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

// 1. The source must be what is committed.
const commit = git(["rev-parse", "HEAD"]);
const changed = git(["status", "--porcelain", "--untracked-files=no"]);
if (changed !== "" && !allowDirty) {
  console.error(`Tracked files have uncommitted changes; commit them first (or pass --allow-dirty):\n${changed}`);
  process.exit(1);
}

// 2. Build.
execFileSync(process.execPath, [join(root, "scripts", "build.ts")], { cwd: root, stdio: "inherit" });

// 3. Prepare the output folder.
mkdirSync(out, { recursive: true });
for (const f of readdirSync(out)) {
  if (owned.has(f)) rmSync(join(out, f), { force: true });
  else console.warn(`note: ${f} in ${out} is not a release artifact; left alone`);
}

// 4. The library: npm pack (package.json "files": dist/src, LICENSE, THIRD_PARTY_NOTICES.md, README.md).
const npm = npmCli();
const npmVersion = execFileSync(process.execPath, [npm, "--version"], { cwd: root, encoding: "utf8" }).trim();
execFileSync(process.execPath, [npm, "pack", "--pack-destination", out, "--silent"], { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
if (!existsSync(join(out, libName))) throw new Error(`npm pack did not write ${libName}`);

// 5. The playground site: dist/ in a folder of its own, with a README.
const staging = join(root, ".scratch", "release-staging");
rmSync(staging, { recursive: true, force: true });
const site = join(staging, siteDir);
cpSync(join(root, "dist"), site, { recursive: true });
writeFileSync(join(site, "package.json"), `${JSON.stringify({ name: `${pkg.name}-playground`, version: pkg.version, private: true, type: "module", license: "Apache-2.0" }, null, 2)}\n`);
writeFileSync(join(site, "README.txt"), [
  `Ronin Script ${pkg.version}: the playground, built from commit ${commit}.`,
  "",
  "Run (Node.js 22.18 or newer):",
  "",
  "  node playground/server.js            serves http://127.0.0.1:47380/ on this machine only",
  "  node playground/server.js --port N   another port (1024 to 65535)",
  "",
  "Folders: playground/ (page, server, fonts with their licences, charts), src/ (the library as",
  "JavaScript, which the page loads), examples/ (the example scripts and the mock grid world).",
  "Licence: Apache-2.0 (LICENSE). Fonts: SIL Open Font License 1.1 (THIRD_PARTY_NOTICES.md).",
  "",
].join("\n"));
// Relative names only: GNU tar would read a drive letter in an archive name as a remote host.
execFileSync("tar", ["-czf", siteName, "-C", relative(out, staging) || ".", siteDir], { cwd: out, stdio: "inherit" });
rmSync(staging, { recursive: true, force: true });

// 6. Licences beside the archives, checksums, build record.
copyFileSync(join(root, "LICENSE"), join(out, "LICENSE"));
copyFileSync(join(root, "THIRD_PARTY_NOTICES.md"), join(out, "THIRD_PARTY_NOTICES.md"));
const files = [libName, siteName, "LICENSE", "THIRD_PARTY_NOTICES.md"];
writeFileSync(join(out, "SHA256SUMS.txt"), files.map((f) => `${sha256(join(out, f))}  ${f}`).join("\n") + "\n");
const command = `npm run release${args.length > 0 ? ` -- ${args.join(" ")}` : ""}`;
writeFileSync(join(out, "BUILD.txt"), [
  `Ronin Script ${pkg.version} release artifacts`,
  "",
  `Commit:   ${commit}${changed !== "" ? " (with uncommitted changes: --allow-dirty)" : ""}`,
  `Date:     ${new Date().toISOString()}`,
  `Command:  ${command}   (run from the repository root)`,
  `Node:     ${process.version}`,
  `npm:      ${npmVersion}`,
  `Platform: ${process.platform} ${process.arch}`,
  "",
  "Files:",
  ...files.map((f) => `  ${f}  (${statSync(join(out, f)).size} bytes)`),
  "  SHA256SUMS.txt  (checksums of the files above)",
  "",
  `Install the library:  npm install ./${libName}`,
  `Run the playground:   tar -xzf ${siteName} && cd ${siteDir} && node playground/server.js`,
  "",
].join("\n"));

console.log(`Release written to ${out}:`);
for (const f of [...files, "SHA256SUMS.txt", "BUILD.txt"]) console.log(`  ${f}`);
