import { execFileSync } from 'node:child_process';
import { composeFiles, repositoryRoot } from './env';
import { waitFor } from './wait';

export interface ComposeOptions {
  input?: string;
  timeoutMs?: number;
}

const composePrefix = composeFiles.flatMap((file) => ['-f', file]);

export function compose(
  args: string[],
  options: ComposeOptions = {},
): string {
  const baseOptions = {
    cwd: repositoryRoot,
    encoding: 'utf8' as const,
    maxBuffer: 20 * 1024 * 1024,
    timeout: options.timeoutMs ?? 300_000,
  };

  if (options.input === undefined) {
    return execFileSync('docker', ['compose', ...composePrefix, ...args], {
      ...baseOptions,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  }

  return execFileSync('docker', ['compose', ...composePrefix, ...args], {
    ...baseOptions,
    input: options.input,
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
}

export function getServiceContainerIds(service: string): string[] {
  return compose(['ps', '-q', service])
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

interface ContainerState {
  running: boolean;
  health: string;
}

function inspectState(id: string): ContainerState {
  const output = execFileSync(
    'docker',
    [
      'inspect',
      '--format',
      '{{.State.Running}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}',
      id,
    ],
    { encoding: 'utf8' },
  ).trim();
  const [running, health] = output.split('|');

  return {
    running: running === 'true',
    health: health ?? 'none',
  };
}

export async function waitForServiceHealthy(
  service: string,
  timeoutMs = 180_000,
): Promise<string[]> {
  return waitFor(
    `service ${service} to become healthy`,
    async () => {
      const ids = getServiceContainerIds(service);
      if (ids.length === 0) {
        return null;
      }

      const states = ids.map((id) => inspectState(id));
      const healthy = states.every(
        (state) =>
          state.running &&
          (state.health === 'healthy' || state.health === 'none'),
      );

      return healthy ? ids : null;
    },
    timeoutMs,
    2_000,
  );
}

export async function waitForServiceStopped(
  service: string,
  timeoutMs = 60_000,
): Promise<void> {
  await waitFor(
    `service ${service} to stop`,
    async () => {
      const ids = getServiceContainerIds(service);
      if (ids.length === 0) {
        return true;
      }

      return ids.every((id) => !inspectState(id).running) ? true : null;
    },
    timeoutMs,
    1_000,
  );
}

export function stopService(service: string): void {
  compose(['stop', service], { timeoutMs: 120_000 });
}

export function startService(service: string): void {
  compose(['start', service], { timeoutMs: 120_000 });
}

export function getContainerLogs(id: string): string {
  return execFileSync('docker', ['logs', id], {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
}

export function serviceLogs(service: string): string {
  return compose(['logs', '--no-color', '--no-log-prefix', service]);
}

export function restartService(service: string): void {
  compose(['restart', service], { timeoutMs: 120_000 });
}

export function execInService(
  service: string,
  command: string[],
  env: Record<string, string> = {},
  input?: string,
): string {
  const envArgs = Object.entries(env).flatMap(([key, value]) => [
    '-e',
    `${key}=${value}`,
  ]);

  return compose(
    ['exec', '-T', ...envArgs, service, ...command],
    { input, timeoutMs: 180_000 },
  );
}
