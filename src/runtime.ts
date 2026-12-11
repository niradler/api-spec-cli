export function isStandaloneBinary(): boolean {
  const runtime = globalThis as { Bun?: { isStandaloneExecutable?: boolean } };
  return runtime.Bun?.isStandaloneExecutable === true;
}
