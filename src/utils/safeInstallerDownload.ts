export type InstallerTargetKey =
  | 'bundle'
  | 'collector-zip'
  | 'master-zip'
  | 'collector-exe'
  | 'master-exe';

export interface ChunkDownloadProgress {
  loadedBytes: number;
  totalBytes: number;
  percent: number;
  speedBytesPerSec: number;
  phase: 'preparing' | 'downloading' | 'verifying' | 'completed';
  sha256Short: string;
}

export interface ReadyInstallerBlob {
  filename: string;
  totalBytes: number;
  sha256Short: string;
  blobUrl: string;
}

export function triggerObjectUrlDownload(blobUrl: string, filename: string): void {
  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}

export async function triggerBrowserBlobSave(
  blob: Blob,
  filename: string,
  existingObjectUrl?: string
): Promise<string> {
  const objectUrl = existingObjectUrl || URL.createObjectURL(blob);

  // Prefer <a download> with ObjectURL first in embedded preview iframes,
  // or showSaveFilePicker when allowed in top-level contexts.
  const isTopWindow = (() => {
    try {
      return window.self === window.top;
    } catch {
      return false;
    }
  })();

  if (isTopWindow && typeof window !== 'undefined' && 'showSaveFilePicker' in window) {
    try {
      const ext = filename.endsWith('.zip') ? '.zip' : filename.endsWith('.exe') ? '.exe' : '';
      const handle = await (
        window as unknown as {
          showSaveFilePicker: (opts: unknown) => Promise<{
            createWritable: () => Promise<{
              write: (data: unknown) => Promise<void>;
              close: () => Promise<void>;
            }>;
          }>;
        }
      ).showSaveFilePicker({
        suggestedName: filename,
        types: ext
          ? [
              {
                description: ext === '.zip' ? 'ZIP 压缩包' : 'Windows 可执行文件',
                accept: { [blob.type || 'application/octet-stream']: [ext] },
              },
            ]
          : undefined,
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return objectUrl;
    } catch (e: unknown) {
      if ((e as { name?: string })?.name === 'AbortError') return objectUrl;
    }
  }

  triggerObjectUrlDownload(objectUrl, filename);
  return objectUrl;
}

function decodeBase64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binStr = atob(b64);
  const len = binStr.length;
  const buf = new ArrayBuffer(len);
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < len; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return bytes;
}

async function fetchSingleChunkWithRetry(
  target: InstallerTargetKey,
  index: number,
  chunkCount: number,
  signal?: AbortSignal
): Promise<Uint8Array<ArrayBuffer>> {
  let lastErr: unknown = null;
  for (let retry = 0; retry < 3; retry++) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    try {
      const res = await fetch(
        `/api/installer/chunk?target=${encodeURIComponent(target)}&index=${index}&t=${Date.now()}`,
        { method: 'GET', cache: 'no-store', signal }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const chunkData = (await res.json()) as { base64?: string; bytes?: number };
      if (!chunkData || !chunkData.base64) {
        throw new Error(`分片 ${index + 1}/${chunkCount} 数据为空`);
      }
      return decodeBase64ToBytes(chunkData.base64);
    } catch (e) {
      if (signal?.aborted || (e instanceof DOMException && e.name === 'AbortError')) {
        throw e;
      }
      lastErr = e;
      await new Promise((r) => setTimeout(r, 300 * (retry + 1)));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(`分片 ${index + 1}/${chunkCount} 拉取失败`);
}

export async function downloadInstallerViaJsonChunks(
  target: InstallerTargetKey,
  options?: {
    filenameOverride?: string;
    signal?: AbortSignal;
    onProgress?: (p: ChunkDownloadProgress) => void;
    concurrency?: number;
  }
): Promise<ReadyInstallerBlob> {
  const signal = options?.signal;
  const onProgress = options?.onProgress;
  const concurrency = Math.max(1, Math.min(8, options?.concurrency ?? 6));

  onProgress?.({
    loadedBytes: 0,
    totalBytes: 0,
    percent: 2,
    speedBytesPerSec: 0,
    phase: 'preparing',
    sha256Short: '',
  });

  const manifestRes = await fetch(
    `/api/installer/manifest?target=${encodeURIComponent(target)}&t=${Date.now()}`,
    { method: 'GET', cache: 'no-store', signal }
  );
  if (!manifestRes.ok) {
    throw new Error(`获取安装包清单失败 (HTTP ${manifestRes.status})`);
  }
  const manifest = (await manifestRes.json()) as {
    ok: boolean;
    filename: string;
    totalBytes: number;
    chunkCount: number;
    mimeType: string;
    sha256: string;
  };

  const finalFilename = options?.filenameOverride || manifest.filename;
  const totalBytes = manifest.totalBytes;
  const chunkCount = manifest.chunkCount;
  const sha256Short = (manifest.sha256 || '').slice(0, 8);

  onProgress?.({
    loadedBytes: 0,
    totalBytes,
    percent: 5,
    speedBytesPerSec: 0,
    phase: 'downloading',
    sha256Short,
  });

  const startMs = performance.now();
  let loadedBytes = 0;
  const byteParts: Uint8Array<ArrayBuffer>[] = new Array(chunkCount);
  let nextIndex = 0;

  const worker = async () => {
    while (true) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const currentIdx = nextIndex++;
      if (currentIdx >= chunkCount) return;

      const bytes = await fetchSingleChunkWithRetry(target, currentIdx, chunkCount, signal);
      byteParts[currentIdx] = bytes;
      loadedBytes += bytes.byteLength;

      const elapsedSec = Math.max(0.05, (performance.now() - startMs) / 1000);
      const speedBytesPerSec = loadedBytes / elapsedSec;
      const percent = Math.min(
        98,
        Math.max(6, Math.round((loadedBytes / Math.max(1, totalBytes)) * 96))
      );

      onProgress?.({
        loadedBytes,
        totalBytes,
        percent,
        speedBytesPerSec,
        phase: 'downloading',
        sha256Short,
      });
    }
  };

  const workerCount = Math.min(concurrency, chunkCount);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  onProgress?.({
    loadedBytes,
    totalBytes,
    percent: 99,
    speedBytesPerSec: loadedBytes / Math.max(0.05, (performance.now() - startMs) / 1000),
    phase: 'verifying',
    sha256Short,
  });

  const blob = new Blob(byteParts as BlobPart[], {
    type: manifest.mimeType || 'application/octet-stream',
  });
  const blobUrl = URL.createObjectURL(blob);
  await triggerBrowserBlobSave(blob, finalFilename, blobUrl);

  onProgress?.({
    loadedBytes,
    totalBytes,
    percent: 100,
    speedBytesPerSec: loadedBytes / Math.max(0.05, (performance.now() - startMs) / 1000),
    phase: 'completed',
    sha256Short,
  });

  return { filename: finalFilename, totalBytes, sha256Short, blobUrl };
}
