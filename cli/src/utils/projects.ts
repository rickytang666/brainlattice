import type { Project } from './replies.js';

// a full uuid pushes the `list` table past 80 columns
const SHORT_ID_LENGTH = 8;

export const shortId = (id: string): string => id.slice(0, SHORT_ID_LENGTH);

export const projectLabel = (project: Project): string => project.title || project.id;

/** null when every part worked, or when the server doesn't know */
export const missingParts = (failed?: number | null, total?: number | null): string | null =>
  failed ? `${failed} of ${total} parts couldn't be read` : null;

/** matches a full id, else a title in any case, else the start of an id as `list` shows it */
export function findProjects(projects: Project[], identifier: string): Project[] {
  const wanted = identifier.toLowerCase();
  const byId = projects.filter(({ id }) => id === wanted);
  if (byId.length > 0) return byId;
  const byTitle = projects.filter(({ title }) => title?.toLowerCase() === wanted);
  if (byTitle.length > 0) return byTitle;
  return wanted.length >= SHORT_ID_LENGTH ? projects.filter(({ id }) => id.startsWith(wanted)) : [];
}

export function formatDate(date: string): string {
  return new Date(date).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
