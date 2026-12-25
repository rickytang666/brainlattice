import chalk from 'chalk';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const CONFIG_DIR = path.join(os.homedir(), '.brainlattice');
const CACHE_FILE = path.join(CONFIG_DIR, 'update-check.json');
const CHECK_INTERVAL = 24 * 60 * 60 * 1000; // 24 hours

/** a notice to print when a newer version is out; looks at most once a day */
export async function findUpdateNotice(currentVersion: string): Promise<string | null> {
  try {
    // check cache
    if (fs.existsSync(CACHE_FILE)) {
      const cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
      if (Date.now() - cache.lastCheck < CHECK_INTERVAL) {
        return null;
      }
    }

    // check npm registry (short timeout)
    const response = await fetch('https://registry.npmjs.org/brainlattice/latest', {
      signal: AbortSignal.timeout(1000),
    });
    if (!response.ok) return null;
    const { version: latestVersion } = (await response.json()) as { version: string };

    // update cache
    if (!fs.existsSync(CONFIG_DIR)) {
      fs.mkdirSync(CONFIG_DIR, { recursive: true });
    }
    fs.writeFileSync(CACHE_FILE, JSON.stringify({
      lastCheck: Date.now(),
      latestVersion
    }));

    // compare versions
    if (isNewer(latestVersion, currentVersion)) {
      return boxen(
        `Update available ${chalk.dim(currentVersion)} → ${chalk.green(latestVersion)}\nRun ${chalk.cyan('npm install -g brainlattice')} to update`,
        { padding: 1, margin: 1, borderStyle: 'round', borderColor: 'yellow' }
      );
    }
  } catch (error) {
    // silently fail on network error
  }
  return null;
}

export function isNewer(candidate: string, current: string): boolean {
  return candidate.localeCompare(current, 'en', { numeric: true }) > 0;
}

// boxen helper to avoid deps
function boxen(text: string, options: any) {
  const lines = text.split('\n');
  const width = Math.max(...lines.map(l => l.replace(/\u001b\[\d+m/g, '').length)) + 4;
  
  const top = chalk.yellow('╭' + '─'.repeat(width - 2) + '╮');
  const bottom = chalk.yellow('╰' + '─'.repeat(width - 2) + '╯');
  
  const content = lines.map(line => {
      const plainLine = line.replace(/\u001b\[\d+m/g, '');
      const padding = ' '.repeat(width - 4 - plainLine.length);
      return chalk.yellow('│ ') + line + padding + chalk.yellow(' │');
  }).join('\n');
  
  return `\n${top}\n${content}\n${bottom}\n`;
}
