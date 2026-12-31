import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type ReleaseManifest = {
  installerVersion: string;
  agentVersion: string;
  nodeVersion: string;
  architecture: string;
  minimumWindows: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
};

let verifiedArtifact: { key: string; valid: boolean } | null = null;

async function sha256File(path: string) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest('hex');
}

export async function GET() {
  const downloadDirectory = join(process.cwd(), 'public', 'downloads');
  const manifestPath = join(downloadDirectory, 'windows-agent-release.json');
  let manifest: ReleaseManifest;

  try {
    manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as ReleaseManifest;
  } catch {
    return Response.json({ available: false }, { headers: { 'Cache-Control': 'no-store' } });
  }

  if (
    manifest.fileName !== 'RxTrace-Line-Agent-Setup.exe' ||
    !/^\d+\.\d+\.\d+$/.test(manifest.installerVersion) ||
    !/^\d+\.\d+\.\d+$/.test(manifest.agentVersion) ||
    !/^\d+\.\d+\.\d+$/.test(manifest.nodeVersion) ||
    manifest.architecture !== 'x64' ||
    !Number.isSafeInteger(manifest.sizeBytes) ||
    manifest.sizeBytes <= 0 ||
    !/^[a-f0-9]{64}$/.test(manifest.sha256)
  ) {
    return Response.json({ available: false }, { headers: { 'Cache-Control': 'no-store' } });
  }

  const artifactPath = join(downloadDirectory, manifest.fileName);
  try {
    const info = await stat(artifactPath);
    if (!info.isFile() || info.size !== manifest.sizeBytes) {
      return Response.json({ available: false }, { headers: { 'Cache-Control': 'no-store' } });
    }
    const cacheKey = `${artifactPath}:${info.size}:${info.mtimeMs}:${manifest.sha256}`;
    let valid = verifiedArtifact?.key === cacheKey ? verifiedArtifact.valid : false;
    if (verifiedArtifact?.key !== cacheKey) {
      valid = (await sha256File(artifactPath)) === manifest.sha256;
      verifiedArtifact = { key: cacheKey, valid };
    }
    if (!valid) return Response.json({ available: false }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return Response.json({ available: false }, { headers: { 'Cache-Control': 'no-store' } });
  }

  return Response.json(
    {
      available: true,
      installerVersion: manifest.installerVersion,
      agentVersion: manifest.agentVersion,
      nodeVersion: manifest.nodeVersion,
      architecture: manifest.architecture,
      minimumWindows: manifest.minimumWindows,
      fileName: manifest.fileName,
      sizeBytes: manifest.sizeBytes,
      sha256: manifest.sha256,
      downloadUrl: `/downloads/${manifest.fileName}`,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
