/** Declared by hand: the Cloudflare plugin generates thousands of lines for one binding. */
declare module 'cloudflare:workers' {
  export const env: {
    ASSETS?: { fetch(request: Request): Promise<Response> }
  }

  export function waitUntil(promise: Promise<unknown>): void
}
