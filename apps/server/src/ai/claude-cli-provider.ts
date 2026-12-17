import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { AiProvider, AiRequest, AiResult } from './provider.js';
import { AiProviderError } from './provider.js';
import { containsKnownSecret, redact } from '../security/redact.js';

/**
 * Claude via the locally installed Claude Code CLI (`claude -p`), signed in with the user's own account. This
 * mirrors how the regression pack's AI failure analyzer calls it: no tools, no session persistence, no MCP,
 * a replaced system prompt and a JSON schema for the answer. Images are not sent through the CLI.
 */
export class ClaudeCliProvider implements AiProvider {
  readonly name = 'claude-cli';
  readonly isMock = false;
  /** Images are written into the CLI's private temporary working directory and read with the Read tool only. */
  readonly supportsImages = true;

  constructor(
    readonly model: string | null,
    private readonly opts: { effort: string; timeoutMs: number; cliPath: string | null },
  ) {}

  private executable(): { command: string; prefixArgs: string[] } {
    const fromFile = (file: string) => {
      const ext = path.extname(file).toLowerCase();
      if (['.js', '.mjs', '.cjs'].includes(ext)) return { command: process.execPath, prefixArgs: [file] };
      if (['.cmd', '.bat'].includes(ext)) {
        const cli = path.join(path.dirname(file), 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
        if (fs.existsSync(cli)) return { command: process.execPath, prefixArgs: [cli] };
        throw new AiProviderError(`${path.basename(file)} needs a shell; set CLAUDE_CLI_PATH to claude.exe or the package cli.js`, 'CLI_NOT_FOUND');
      }
      return { command: file, prefixArgs: [] };
    };
    if (this.opts.cliPath) {
      if (!fs.existsSync(this.opts.cliPath)) throw new AiProviderError(`CLAUDE_CLI_PATH does not exist: ${this.opts.cliPath}`, 'CLI_NOT_FOUND');
      return fromFile(this.opts.cliPath);
    }
    const names = process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'];
    const dirs = String(process.env.PATH ?? process.env.Path ?? '').split(path.delimiter).filter(Boolean);
    dirs.push(path.join(os.homedir(), '.local', 'bin'));
    for (const name of names) for (const dir of dirs) {
      const file = path.join(dir, name);
      if (fs.existsSync(file)) return fromFile(file);
    }
    throw new AiProviderError('Claude Code CLI ("claude") not found on PATH or ~/.local/bin; install it or set CLAUDE_CLI_PATH.', 'CLI_NOT_FOUND');
  }

  private run(args: string[], input: string | null, timeoutMs: number, files: { name: string; data: Buffer }[] = []): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
    const exe = this.executable();
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aqa-claude-'));
    for (const f of files) fs.writeFileSync(path.join(workDir, f.name), f.data);
    // The child gets a minimal environment: never the platform's own secrets.
    const env: NodeJS.ProcessEnv = {};
    for (const k of ['PATH', 'Path', 'PATHEXT', 'SYSTEMROOT', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'LANG', 'CLAUDE_CONFIG_DIR']) {
      if (process.env[k] !== undefined) env[k] = process.env[k];
    }
    return new Promise((resolve) => {
      const child = spawn(exe.command, [...exe.prefixArgs, ...args], { cwd: workDir, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, timeoutMs);
      child.stdout.on('data', (d) => (stdout += d.toString('utf8')));
      child.stderr.on('data', (d) => (stderr += d.toString('utf8')));
      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({ code: null, stdout, stderr: String(err.message), timedOut });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        fs.rmSync(workDir, { recursive: true, force: true });
        resolve({ code, stdout, stderr, timedOut });
      });
      if (input !== null) child.stdin.end(input, 'utf8');
      else child.stdin.end();
    });
  }

  async generate<T>(req: AiRequest<T>): Promise<AiResult<T>> {
    if (containsKnownSecret(req.system) || containsKnownSecret(req.user)) {
      throw new AiProviderError('The AI request contained a configured secret value and was not sent.', 'UNSAFE_PAYLOAD');
    }
    const started = Date.now();
    const schema = z.toJSONSchema(req.schema, { target: 'draft-7', io: 'output' });
    const args = [
      '-p',
      '--output-format', 'json',
      '--json-schema', JSON.stringify(schema),
      '--system-prompt', req.system,
      // No tools at all, except Read when evidence images are attached: with --permission-prompts none the CLI
      // confines file tools to the working directory (a fresh temp dir holding only these images) and denies the rest.
      // Never pre-approve Read (--allowed-tools Read would allow reading ANY file): reads inside the working
      // directory need no permission, everything else would need a prompt, which --permission-prompts none denies.
      ...(req.images?.length ? ['--tools', 'Read'] : ['--tools', '']),
      '--no-session-persistence',
      '--safe-mode',
      '--strict-mcp-config',
      '--disable-slash-commands',
      '--permission-prompts', 'none',
    ];
    if (this.model) args.push('--model', this.model);
    if (this.opts.effort) args.push('--effort', this.opts.effort);

    const files = (req.images ?? []).map((img, i) => ({ name: `evidence-${i + 1}.${img.mediaType === 'image/png' ? 'png' : 'jpg'}`, data: Buffer.from(img.base64, 'base64'), label: img.label }));
    const user = files.length
      ? `${req.user}

Evidence images (real files from the test run, in your working directory; open each with the Read tool before answering):
${files.map((f) => `- ./${f.name}: ${f.label}`).join('\n')}`
      : req.user;
    const call = await this.run(args, user, this.opts.timeoutMs, files);
    if (call.timedOut) throw new AiProviderError('Claude CLI timed out.', 'TIMEOUT');
    const envelope = lastJsonObject(call.stdout);
    if (call.code !== 0 || !envelope || envelope.is_error) {
      const msg = redact(String(envelope?.result ?? call.stderr ?? '')).replace(/\s+/g, ' ').slice(0, 300);
      if (/auth|log ?in|credential/i.test(msg)) throw new AiProviderError(`Claude CLI is not signed in: ${msg}`, 'AUTH');
      throw new AiProviderError(`Claude CLI failed (exit ${call.code}): ${msg || 'no output'}`, 'API_ERROR');
    }
    let answer: unknown = envelope.structured_output;
    if (!answer || typeof answer !== 'object') {
      const text = String(envelope.result ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
      try {
        answer = JSON.parse(text);
      } catch {
        throw new AiProviderError('Claude CLI answer is not JSON.', 'INVALID_OUTPUT');
      }
    }
    const parsed = req.schema.safeParse(answer);
    if (!parsed.success) throw new AiProviderError(`Claude CLI answer did not match the schema: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`, 'INVALID_OUTPUT');
    const modelUsed = envelope.modelUsage && typeof envelope.modelUsage === 'object' ? Object.keys(envelope.modelUsage)[0] ?? this.model : this.model;
    return {
      output: parsed.data,
      provider: this.name,
      model: modelUsed ?? null,
      isMock: false,
      usage: { inputTokens: envelope.usage?.input_tokens ?? null, outputTokens: envelope.usage?.output_tokens ?? null },
      durationMs: Date.now() - started,
    };
  }

  async check() {
    try {
      const v = await this.run(['--version'], null, 20_000);
      if (v.code !== 0) return { ok: false, detail: 'Claude CLI did not start.' };
      const s = await this.run(['auth', 'status', '--json'], null, 20_000);
      const status = lastJsonObject(s.stdout);
      const signedIn = status ? Boolean(status.loggedIn ?? status.authenticated ?? status.signedIn ?? true) : null;
      return { ok: signedIn !== false, detail: `Claude CLI ${v.stdout.trim()}${signedIn === false ? ' (not signed in)' : ''}` };
    } catch (err) {
      return { ok: false, detail: (err as Error).message };
    }
  }
}

function lastJsonObject(stdout: string): any | null {
  const trimmed = stdout.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    /* fall through to line scan */
  }
  const lines = trimmed.split(/\r?\n/).reverse();
  for (const line of lines) {
    const l = line.trim();
    if (l.startsWith('{') && l.endsWith('}')) {
      try {
        return JSON.parse(l);
      } catch {
        /* keep scanning */
      }
    }
  }
  return null;
}
