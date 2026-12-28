import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it, onTestFinished } from 'vitest';
import { downloadFile, uploadPdf } from '../src/utils/transfer.js';

async function startStorageThatHangsUpMidReply(): Promise<string> {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Length': 100 });
      res.write('x', () => res.destroy());
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => void server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

it('fails an upload whose reply is cut off, rather than waiting forever', async () => {
  await expect(uploadPdf(await startStorageThatHangsUpMidReply(), Buffer.from('%PDF'))).rejects.toThrow(
    'could not upload the PDF',
  );
});

it('says the download failed when the vault is cut off', async () => {
  await expect(downloadFile(await startStorageThatHangsUpMidReply())).rejects.toThrow('could not download the vault');
});
