import http from 'node:http';
import https from 'node:https';

// not fetch: it gives up after 5 minutes without a reply, which a big pdf on a slow uplink can exceed
export function uploadPdf(url: string, pdf: Buffer, signal?: AbortSignal): Promise<void> {
  const { request } = url.startsWith('https:') ? https : http;
  return new Promise((resolve, reject) => {
    const fail = (error: Error) => reject(new Error(`could not upload the pdf: ${error.message}`));
    const req = request(
      url,
      { method: 'PUT', headers: { 'Content-Type': 'application/pdf', 'Content-Length': pdf.length }, signal },
      (res) => {
        res.resume();
        // a reply cut off midway never emits 'end', and node drops its error unless someone listens
        res.on('error', fail);
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          if (status >= 200 && status < 300) resolve();
          else reject(new Error(`could not upload the pdf (http ${status})`));
        });
      },
    );
    req.on('error', fail);
    req.end(pdf);
  });
}

export async function downloadFile(url: string, signal?: AbortSignal): Promise<Uint8Array> {
  const connectionFailed = () => {
    throw new Error('could not download the vault: connection failed');
  };
  const res = await fetch(url, { signal }).catch(connectionFailed);
  if (!res.ok) throw new Error(`could not download the vault (http ${res.status})`);
  return new Uint8Array(await res.arrayBuffer().catch(connectionFailed));
}
