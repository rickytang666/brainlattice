import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PDF_MARKER = '%PDF-';
// readers accept the marker anywhere in the first 1024 bytes
const PDF_HEADER_BYTES = 1024;

// only a leading ~ means home: icloud folders have names like iCloud~md~obsidian
export const resolvePath = (input: string): string => path.resolve(input.replace(/^~(?=$|[\\/])/, os.homedir()));

export function assertPdf(filePath: string): void {
  const stats = fs.statSync(filePath, { throwIfNoEntry: false });
  if (!stats) throw new Error(`file not found: ${filePath}`);
  if (!stats.isFile() || !readHeader(filePath).includes(PDF_MARKER)) throw new Error(`not a pdf: ${filePath}`);
}

function readHeader(filePath: string): string {
  const file = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(PDF_HEADER_BYTES);
    return header.toString('latin1', 0, fs.readSync(file, header, 0, PDF_HEADER_BYTES, 0));
  } finally {
    fs.closeSync(file);
  }
}
