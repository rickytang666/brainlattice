// the server's replies, with only the fields the cli reads. nothing checks them at run time, so they must match backend/

export interface ErrorReply {
  // a sentence, or a list of objects when the request was invalid
  detail?: unknown;
}

export interface Account {
  user_id: string;
  project_count: number;
}

export interface TransferResult {
  transferred_count: number;
}

export interface Project {
  id: string;
  title: string;
  status: 'processing' | 'complete' | 'failed';
  created_at: string;
  // null until complete, and again after 7 days, when the server deletes the job; missing from an older server
  failed_parts?: number | null;
  total_parts?: number | null;
}

export interface UploadSlot {
  project_id: string;
  upload_url: string;
  s3_key: string;
}

export interface StartedIngest {
  job_id: string;
}

export interface IngestJob {
  status: 'pending' | 'processing' | 'completed' | 'failed';
  progress: number;
  metadata: { message?: string | null };
  // null until the job ends
  result: IngestResult | null;
}

export interface IngestResult {
  // only on a failed job, which has none of the other fields
  error?: string;
  extraction_chunks?: number;
  failed_chunks?: number;
  graph_nodes?: number;
  graph_preview?: { nodes: { outbound_links: string[] }[] };
}

export interface StartedExport {
  already_running: boolean;
}

export interface ExportStatus {
  status: 'none' | 'pending' | 'generating' | 'complete' | 'failed';
  message?: string;
  retrying?: boolean;
  // only on a failed export
  error?: string;
  // only on a complete export
  total_notes?: number;
  failed_notes?: number;
}

export interface VaultDownload {
  download_url: string;
}
