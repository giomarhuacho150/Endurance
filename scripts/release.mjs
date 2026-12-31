// Keep installers out of the draft unless each expected bundle exists
// and belongs to the tag being built.
import { copyFileSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";

const json = file => JSON.parse(readFileSync(file, "utf8"));
const { version } = json("package.json");
assert.match(version, /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/);
assert.equal(json("src-tauri/tauri.conf.json").version, version);
const cargo = readFileSync("src-tauri/Cargo.toml", "utf8");
assert.equal(cargo.match(/^version\s*=\s*"([^"]+)"/m)?.[1], version);
if (process.env.GITHUB_REF_TYPE === "tag") {
  assert.equal(process.env.GITHUB_REF_NAME, "v" + version);
}

const [, , command, target, bundles] = process.argv;
if (command === "version") {
  console.log("v" + version);
} else {
  assert.equal(command, "stage");
  assert.match(target, /^[a-z0-9_-]+$/);
  const root = join("src-tauri", "target", target, "release", "bundle");
  const suffix = { nsis: "-setup.exe", deb: ".deb", rpm: ".rpm", appimage: ".AppImage", dmg: ".dmg" };
  const out = "release-files";
  mkdirSync(out, { recursive: true });
  for (const kind of bundles.split(",")) {
    if (kind === "app") continue;
    assert(Object.hasOwn(suffix, kind));
    const directory = join(root, kind);
    const files = readdirSync(directory).filter(name =>
      name.toLowerCase().startsWith("endurance") && name.includes(version) && name.endsWith(suffix[kind]),
    );
    assert.equal(files.length, 1, "Expected one Endurance " + kind + " installer for " + version);
    const [file] = files;
    const source = join(directory, file);
    assert(statSync(source).size > 0);
    // Tauri uses a hyphenated RPM name. Preserve the package metadata inside.
    const installer = kind === "rpm" ? file.replace(/^Endurance-/, "Endurance_") : file;
    assert(installer.startsWith("Endurance_"));
    copyFileSync(source, join(out, installer));
    console.log(installer);
  }
  if (target.endsWith("-apple-darwin")) {
    const file = ["Endurance", version, target.split("-")[0]].join("_") + ".app.tar.gz";
    execFileSync("tar", ["-czf", join(out, file), "-C", join(root, "macos"), "Endurance.app"]);
  }
}
