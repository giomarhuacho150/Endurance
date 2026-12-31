import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  compareSemver,
  formatInstallerBytes,
  isNewerVersion,
  parseSemver,
} from "../src/lib/semver.ts";
import { buildAlbionItemIconUrl } from "../src/lib/albionItems.ts";
import { ALBION_BARE_AVATARS, ALBION_FEMALE_AVATARS } from "../src/lib/avatar.ts";

test("SemVer comparison handles patch, major, equal, prerelease, and invalid versions", () => {
  assert.equal(compareSemver("0.9.0", "0.9.1"), -1);
  assert.equal(compareSemver("0.9.1", "0.9.0"), 1);
  assert.equal(isNewerVersion("0.9.1", "0.9.0"), true);
  assert.equal(isNewerVersion("v0.9.1", "0.9.0"), true);

  assert.equal(compareSemver("0.9.0", "1.0.0"), -1);
  assert.equal(isNewerVersion("1.0.0", "0.9.0"), true);

  assert.equal(compareSemver("0.9.0", "0.9.0"), 0);
  assert.equal(compareSemver("v0.9.0+build.5", "0.9.0"), 0);
  assert.equal(isNewerVersion("0.9.0", "0.9.0"), false);
  assert.equal(isNewerVersion("0.8.9", "0.9.0"), false);

  assert.equal(compareSemver("0.9.0-beta.1", "0.9.0"), -1);
  assert.equal(compareSemver("0.9.0", "0.9.0-rc.1"), 1);
  assert.equal(compareSemver("0.9.1-rc.1", "0.9.0"), 1);
  assert.equal(compareSemver("0.9.0-alpha.1", "0.9.0-beta.1"), -1);
  assert.equal(compareSemver("0.9.0-beta.2", "0.9.0-beta.10"), -1);
  assert.equal(compareSemver("0.9.0-1", "0.9.0-alpha"), -1);

  for (const bad of ["", "v1", "vv0.9.1", "01.0.0", "0.9.0-01", "0.9.0/../../x"]) {
    assert.equal(parseSemver(bad), null, bad);
    assert.equal(compareSemver(bad, "0.9.0"), null, bad);
    assert.equal(isNewerVersion(bad, "0.9.0"), false, bad);
  }

  assert.equal(formatInstallerBytes(24 * 1024 * 1024, "es"), "24,0 MB");
  assert.equal(formatInstallerBytes(24 * 1024 * 1024, "en"), "24.0 MB");
});

test("version is aligned to 0.9.0-beta.1 across package.json, Cargo.toml, and tauri.conf.json", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  const tauri = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
  const cargo = readFileSync("src-tauri/Cargo.toml", "utf8");
  const cargoVersion = cargo.match(/^version\s*=\s*"([^"]+)"/m)?.[1];

  assert.equal(pkg.version, "0.9.0-beta.1");
  assert.equal(tauri.version, "0.9.0-beta.1");
  assert.equal(cargoVersion, "0.9.0-beta.1");
});

test("official female avatars, Albion UI icons, and CombatLoot item icons resolve cleanly", () => {
  assert.equal(ALBION_FEMALE_AVATARS.length, 10);
  for (const avatar of ALBION_BARE_AVATARS) {
    assert.ok(
      existsSync(resolve("public", avatar.slice(1))),
      `Missing avatar asset on disk: ${avatar}`,
    );
  }
  for (const icon of [
    "/assets/icons/albion/icon_module_attack.png",
    "/assets/icons/albion/CURSOR_execute_crystal.png",
    "/assets/icons/albion/icon_module_silver.png",
    "/assets/icons/albion/icon_module_fame.png",
    "/assets/icons/albion/icon_loot_bag.png",
    "/assets/banners/banner-39.jpg",
    "/assets/icons/albion/icon_module_tax.png",
  ]) {
    assert.ok(
      existsSync(resolve("public", icon.slice(1))),
      `Missing Albion UI icon on disk: ${icon}`,
    );
  }
  for (const itemId of [
    "T4_SILVERBAG_NONTRADABLE",
    "T4_RUNE",
    "T4_SOUL",
    "T4_RELIC",
    "T6_RANDOM_DUNGEON_SOLO_TOKEN_1",
  ]) {
    const url = buildAlbionItemIconUrl(itemId, 1, 64);
    assert.ok(url.startsWith("https://render.albiononline.com/v1/item/"), itemId);
  }
});
