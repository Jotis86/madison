import type { Server } from 'node:http';

/** `seen`: what the fake was asked, with the key and the body, in order. */
export function fakeOpenRouter(): { server: Server; seen: { path: string; key: string; body: Record<string, any> | null }[] };
