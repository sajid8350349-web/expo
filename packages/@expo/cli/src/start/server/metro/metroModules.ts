import { _freeModule } from '@expo/require-utils';
import { AsyncLocalStorage } from 'node:async_hooks';
import { finished } from 'node:stream';

import { event } from './ssrEvents';

const globals = globalThis as Record<string, unknown>;
const current = new AsyncLocalStorage<MetroModules>();

// Track the original exports before Metro wraps them or callers destructure them.
export class MetroModules {
  private cleanup = new Set<() => void>();
  private users = 1;

  constructor(private readonly runtime?: 'shared') {}

  static evaluate<T>(prefix: string, evaluate: () => T): T {
    const owner = current.getStore();
    if (!owner?.users) {
      return evaluate();
    }

    // NOTE(@kitten): Keep these globals in sync with Expo's fork of Metro's require polyfill
    // in metro-require/require.ts. The refresh hooks and other polyfills are unprefixed.
    const keys = ['__c', '__r', '__d', '__registerSegment', '__accept'].map((key) => prefix + key);
    keys.push('$RefreshReg$', '$RefreshSig$', 'ErrorUtils', '$$require_external');
    const previous = keys.map(
      (key) => [key, Object.getOwnPropertyDescriptor(globals, key)] as const
    );
    try {
      const result = evaluate();
      owner.cleanup.add(() => _freeModule(result));
      return result;
    } finally {
      for (const [key, descriptor] of previous) {
        const installed = Object.getOwnPropertyDescriptor(globals, key)?.value;
        // Modules-only chunks use the existing registry. Only clear a newly installed one.
        if (installed === descriptor?.value) continue;
        if (key === prefix + '__c' && typeof installed === 'function') {
          owner.cleanup.add(installed);
        }
        // RSC loads additional chunks into its runtime across requests. Request-local
        // bundles can restore the previous globals as soon as synchronous evaluation ends.
        if (owner.runtime === 'shared') {
          owner.cleanup.add(() => {
            if (globals[key] === installed) Reflect.deleteProperty(globals, key);
          });
        } else if (descriptor) {
          Object.defineProperty(globals, key, descriptor);
        } else {
          Reflect.deleteProperty(globals, key);
        }
      }
    }
  }

  private static retain() {
    const owner = current.getStore();
    if (!owner?.users) return;
    owner.users++;
    return owner.release;
  }

  // Promise.all rejects early, but other pages may still be using the same loader.
  static all<T extends readonly unknown[] | []>(tasks: T) {
    const release = MetroModules.retain();
    if (release) Promise.allSettled(tasks).then(release);
    return Promise.all(tasks);
  }

  static retainForStream(response: Response) {
    const release = response.body && MetroModules.retain();
    if (release) {
      // Node supports web streams here, but @types/node only declares Node streams.
      finished(response.body as unknown as NodeJS.ReadableStream, release);
    }
    return response;
  }

  run<T>(fn: () => T): T {
    return current.run(this, fn);
  }

  // An invalidated RSC cache can still be serving a response.
  retainForRequest() {
    const request = current.getStore();
    if (request?.users && request !== this && !request.cleanup.has(this.release)) {
      request.cleanup.add(this.release);
      this.users++;
    }
  }

  release = () => {
    if (--this.users === 0) {
      for (const dispose of this.cleanup) {
        try {
          dispose();
        } catch (error) {
          event('module_disposal_failed', { error: event.error(error as Error) });
        }
      }
      this.cleanup.clear();
    }
  };
}

export async function withMetroModules<Args extends unknown[], T>(
  fn: (...args: Args) => Promise<T>,
  ...args: Args
): Promise<T> {
  const modules = new MetroModules();
  try {
    return await current.run(modules, fn, ...args);
  } finally {
    modules.release();
  }
}
