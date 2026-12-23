import { jsonRequest } from "./release-lib.mjs";
import { digest } from "./release-artifacts.mjs";

const ATTEMPTS = 60;
const waitForPropagation = () => new Promise((resolve) => setTimeout(resolve, 10000));

// npm installs from the full package document, but other clients can use the abbreviated one. The registry caches both
// separately, so a version can be visible in one and still missing in the other.
const INSTALL_DOCUMENTS = ["application/json", "application/vnd.npm.install-v1+json"];

export async function verifyPublishedPackage(pkg, bytes, {
  request = jsonRequest,
  attempts = ATTEMPTS,
  pause = waitForPropagation
} = {}) {
  const expected = `sha512-${digest(bytes, "sha512", "base64")}`;
  // Match npm's canonical scoped-package URL.
  const packageUrl = `https://registry.npmjs.org/${encodeURIComponent(pkg.name).replace(/^%40/, "@").replaceAll("%2F", "%2f")}`;
  const url = `${packageUrl}/${pkg.version}`;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const metadata = await request(url, { allowMissing: true });
      if (metadata) {
        const versionIntegrity = metadata.dist?.integrity;
        if (versionIntegrity != null && versionIntegrity !== expected) throw new Error(`npm integrity mismatch: ${pkg.name}`);
        if (versionIntegrity === expected && metadata.dist.attestations?.url) {
          const provenance = await request(metadata.dist.attestations.url, { allowMissing: true });
          if (provenance?.attestations?.some((entry) => entry.predicateType === "https://slsa.dev/provenance/v1")) {
            if (await isInstallable(pkg, packageUrl, expected, request)) return;
          }
        }
      }
    } catch (error) {
      if (error.status !== 429 && !(error.status >= 500 && error.status <= 599)) throw error;
    }
    if (attempt + 1 < attempts) await pause();
  }
  throw new Error(`Timed out waiting for npm metadata and provenance: ${pkg.name}@${pkg.version}`);
}

async function isInstallable(pkg, packageUrl, expected, request) {
  for (const accept of INSTALL_DOCUMENTS) {
    const document = await request(packageUrl, { allowMissing: true,
      headers: { Accept: accept, "Cache-Control": "no-cache" } });
    const integrity = document?.versions?.[pkg.version]?.dist?.integrity;
    if (integrity != null && integrity !== expected) throw new Error(`npm install integrity mismatch: ${pkg.name}`);
    if (integrity !== expected) return false;
  }
  return true;
}

// The registry is cached, so an npm command can still miss a version that an earlier request already returned. Only
// that error, for a version of this release, is retried.
export async function runWhenPublished(run, manifests, { attempts = ATTEMPTS, pause = waitForPropagation } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return run();
    } catch (error) {
      if (attempt >= attempts || !isUnpropagatedVersion(error, manifests)) throw error;
    }
    console.log(`npm does not serve every released version yet (attempt ${attempt} of ${attempts})`);
    await pause();
  }
}

function isUnpropagatedVersion(error, manifests) {
  const output = String(error.stderr ?? "");
  return /^npm (?:error|ERR!) code ETARGET\r?$/m.test(output) && manifests.some((pkg) =>
    ["", "^"].some((range) => output.includes(`No matching version found for ${pkg.name}@${range}${pkg.version}.`)));
}
