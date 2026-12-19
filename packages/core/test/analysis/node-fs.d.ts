// Minimal typing for the node:fs calls used by these tests (the repo has no @types/node).
// Ambient declarations merge harmlessly with @types/node if it is added later.
declare module 'node:fs' {
  export function readFileSync(path: URL | string): Uint8Array;
  export function readFileSync(path: URL | string, encoding: 'utf8'): string;
  export function writeFileSync(path: URL | string, data: Uint8Array | string): void;
  export function existsSync(path: URL | string): boolean;
}
