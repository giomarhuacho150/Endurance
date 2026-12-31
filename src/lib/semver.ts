export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: Array<number | string>;
}

const SEMVER_PATTERN =
  /^[vV]?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

const NUMERIC_ID = /^(0|[1-9]\d*)$/;

export function parseSemver(raw: string): ParsedSemver | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 96) return null;
  const match = trimmed.match(SEMVER_PATTERN);
  if (!match) return null;

  const prerelease: Array<number | string> = [];
  if (match[4]) {
    for (const part of match[4].split(".")) {
      if (!part) return null;
      if (/^\d+$/.test(part)) {
        if (!NUMERIC_ID.test(part)) return null;
        prerelease.push(Number(part));
      } else {
        prerelease.push(part);
      }
    }
  }

  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
  };
}

/**
 * Compares two SemVer 2.0.0 version strings.
 * Returns -1 if `a < b`, 0 if `a == b`, 1 if `a > b`, or `null` if either is invalid.
 */
export function compareSemver(a: string, b: string): -1 | 0 | 1 | null {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) return null;

  if (left.major !== right.major) return left.major > right.major ? 1 : -1;
  if (left.minor !== right.minor) return left.minor > right.minor ? 1 : -1;
  if (left.patch !== right.patch) return left.patch > right.patch ? 1 : -1;

  const leftPre = left.prerelease;
  const rightPre = right.prerelease;
  if (leftPre.length === 0 && rightPre.length === 0) return 0;
  if (leftPre.length === 0) return 1;
  if (rightPre.length === 0) return -1;

  const count = Math.min(leftPre.length, rightPre.length);
  for (let i = 0; i < count; i++) {
    const l = leftPre[i];
    const r = rightPre[i];
    if (l === r) continue;
    const lNum = typeof l === "number";
    const rNum = typeof r === "number";
    if (lNum && rNum) return l > r ? 1 : -1;
    if (lNum !== rNum) return lNum ? -1 : 1;
    return l > r ? 1 : -1;
  }

  if (leftPre.length === rightPre.length) return 0;
  return leftPre.length > rightPre.length ? 1 : -1;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  return compareSemver(candidate, current) === 1;
}

export function formatInstallerBytes(
  bytes: number | null | undefined,
  lang: "es" | "en",
): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return "";
  const mb = bytes / (1024 * 1024);
  const sep = lang === "es" ? "," : ".";
  if (mb >= 1) {
    return `${mb.toFixed(1).replace(".", sep)} MB`;
  }
  const kb = Math.max(1, Math.round(bytes / 1024));
  return `${kb} KB`;
}
