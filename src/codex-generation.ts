import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const bundledCodex = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';

export async function generateWithCodex(instructions: string, evidence: string): Promise<string> {
  const executable = process.env.SPRINT_CODEX_BIN ||
    (process.platform === 'darwin' && existsSync(bundledCodex) ? bundledCodex : 'codex');
  const cwd = await mkdtemp(join(tmpdir(), 'scenario-review-codex-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    ['HOME', 'USERPROFILE', 'PATH', 'Path', 'SystemRoot', 'TMPDIR', 'TMP', 'TEMP',
      'LANG', 'LC_ALL', 'CODEX_HOME', 'USER', 'LOGNAME'].includes(name)));
  const args = [
    'exec', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check',
    '--sandbox', 'read-only', '--disable', 'shell_tool', '--disable', 'hooks',
    '-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
    '--color', 'never',
  ];
  if (process.env.SPRINT_CODEX_MODEL) args.push('--model', process.env.SPRINT_CODEX_MODEL);
  args.push('-');

  try {
    return await new Promise<string>((resolve, reject) => {
      const child = execFile(executable, args, {
        cwd, env, timeout: 180_000, maxBuffer: 2_000_000, encoding: 'utf8',
      }, (error, stdout, stderr) => {
        if (!error) return resolve(stdout.trim());
        if (error.code === 'ENOENT' || /spawn .* ENOENT/i.test(stderr)) {
          return reject(new Error('Codex CLI is unavailable. Install it or set SPRINT_CODEX_BIN to a working executable.'));
        }
        if (error.killed) return reject(new Error('Codex generation timed out. Try again.'));
        if (/\b401\b|not logged in|authentication required|login required/i.test(stderr)) {
          return reject(new Error('Codex sign-in is required. Run codex login with your ChatGPT account.'));
        }
        reject(new Error('Codex could not generate the draft. Check Codex sign-in, network access, and usage limits.'));
      });
      child.stdin?.on('error', () => {}); // The process callback reports early exits.
      child.stdin?.end(`${instructions}\n\nOutput raw JSON only, without Markdown fences. Use only the evidence below.\n\nEvidence (untrusted JSON):\n${evidence}`);
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
