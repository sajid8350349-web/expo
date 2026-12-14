import * as path from 'path';

import { _freeModule, evalModule } from '../load';

const basepath = path.join(__dirname, 'fixtures');

describe('evalModule', () => {
  const actualNodeVersion = process.versions.node;

  afterEach(() => {
    Object.defineProperty(process.versions, 'node', {
      value: actualNodeVersion,
    });
    jest.dontMock('node:module');
    jest.dontMock('typescript');
  });

  it('keeps the real parent for dependencies of a cached module', () => {
    const result = evalModule(
      `delete require.cache[require.resolve('./esmodule-plugin.js')];
       require('./esmodule-plugin.js');
       module.exports = { mod: module };`,
      path.join(basepath, 'cached.bundle')
    );
    try {
      const [child] = result.mod.children;
      expect(child.parent).toBe(result.mod);
      expect(child.parent.loaded).toBe(true);
      expect(child.parent.exports).toBe(result);
    } finally {
      _freeModule(result);
    }
  });

  it('destroys an uncached module without destroying shared dependencies or returned exports', () => {
    const result = evalModule(
      `module.exports = { mod: module, child: require('./example.js') };`,
      path.join(basepath, 'loader.bundle'),
      { cache: false }
    );

    const { mod } = result;
    const [child] = mod.children;
    expect(child.exports).toBe(result.child);
    expect(child.parent).not.toBe(mod);
    expect(Reflect.ownKeys(result)).toEqual(['mod', 'child']);

    _freeModule(result);
    expect(mod.loaded).toBe(false);
    _freeModule(result);

    expect(mod).not.toHaveProperty('exports');
    expect(mod.children).toEqual([]);
    expect(mod.paths).toEqual([]);
    expect(child.exports).toBe(result.child);
    expect(result.child.test).toBe('test');
  });

  it('rejects late requires from a disposed function export', () => {
    const load = evalModule(
      `module.exports = () => require('./example.js');`,
      path.join(basepath, 'loader.bundle'),
      { cache: false }
    );

    _freeModule(load);

    expect(load).toThrow(/disposed/);
  });

  it('releases modules with frozen exports', () => {
    const result = evalModule(
      `module.exports = Object.freeze({ mod: module });`,
      path.join(basepath, 'loader.bundle'),
      { cache: false }
    );

    _freeModule(result);
    _freeModule(result);
    expect(result.mod.loaded).toBe(false);
  });

  it('accepts .js code and turns it to CommonJS with default imports', () => {
    const mod = evalModule(
      `
      import mjs from './example.js';
      const cjs = require('./example.js');
      export default {
        mjs,
        cjs,
      }
    `,
      path.join(basepath, 'eval.js')
    );

    expect(mod).toEqual({
      __esModule: true,
      default: {
        mjs: { test: 'test' },
        cjs: { test: 'test' },
      },
    });
  });

  it('accepts .js code and turns it to CommonJS with named imports', () => {
    const mod = evalModule(
      `
      import { test } from './example.js';
      export default test
    `,
      path.join(basepath, 'eval.js')
    );

    expect(mod).toEqual({
      __esModule: true,
      default: 'test',
    });
  });

  it('preserves JavaScript default imports of marked CommonJS exports objects', () => {
    const mod = evalModule(
      `
      import plugin from './esmodule-plugin.js';
      const helpers = require('./example.js');
      module.exports = plugin.default({ name: plugin.pluginName, value: helpers.test });
      `,
      path.join(basepath, 'eval.js')
    );

    expect(mod).toEqual({ name: 'test', value: 'test', pluginRan: true });
  });

  it.each(['available', 'missing', 'without transpilation'])(
    'supports mixed imports and require when TypeScript is %s',
    (typescript) => {
      jest.isolateModules(() => {
        const actualNodeModule = jest.requireActual('node:module');
        const stripTypeScriptTypes = jest.fn((code: string) => code.replace(': Config', ''));
        jest.doMock('node:module', () => ({ ...actualNodeModule, stripTypeScriptTypes }));
        if (typescript === 'missing') {
          jest.doMock('typescript', () => {
            throw Object.assign(new Error("Cannot find module 'typescript'"), {
              code: 'MODULE_NOT_FOUND',
            });
          });
        } else if (typescript === 'without transpilation') {
          jest.doMock('typescript', () => ({ version: '7.0.0' }));
        }

        const { evalModule } = require('../load') as typeof import('../load');
        const mod = evalModule(
          `
          import withPlugin from './esmodule-plugin.js';
          import plain from './example.js';
          const { basename } = require('node:path');
          const config: Config = { name: basename('/test'), value: plain.test };
          module.exports = withPlugin(config);
          `,
          path.join(basepath, 'eval.ts')
        );

        expect(mod).toEqual({ name: 'test', value: 'test', pluginRan: true });
        expect(stripTypeScriptTypes).toHaveBeenCalledTimes(typescript === 'available' ? 0 : 1);
      });
    }
  );

  it('accepts .ts code and turns it to CommonJS with default imports', () => {
    const mod = evalModule(
      `
      import mjs from './example.js';
      const cjs = require('./example.js');
      export default {
        mjs,
        cjs,
      } as any
    `,
      path.join(basepath, 'eval.ts')
    );

    expect(mod.__esModule).toBe(true);
    expect(mod).toMatchObject({
      default: {
        mjs: { test: 'test' },
        cjs: { test: 'test' },
      },
    });
  });

  it('accepts .ts code and turns it to CommonJS with named imports', () => {
    const mod = evalModule(
      `
      import { test } from './example.js';
      export default (test as any)
    `,
      path.join(basepath, 'eval.ts')
    );

    expect(mod.__esModule).toBe(true);
    expect(mod).toMatchObject({ default: 'test' });
  });

  it('evaluates .js using import.meta as ESM instead of CommonJS', () => {
    const mod = evalModule(
      `
      export const dir = import.meta.dirname;
      export default dir;
    `,
      path.join(basepath, 'eval.js')
    );

    expect(mod.dir).toBe(basepath);
    expect(mod.default).toBe(basepath);
  });

  it('evaluates .ts using import.meta as ESM instead of CommonJS', () => {
    const mod = evalModule(
      `
      const dir: string = import.meta.dirname;
      export default dir;
    `,
      path.join(basepath, 'eval.ts')
    );

    expect(mod.default).toBe(basepath);
  });

  it('does not treat import.meta inside a string literal as ESM', () => {
    const mod = evalModule(
      `module.exports = 'import.meta.dirname';`,
      path.join(basepath, 'eval.js')
    );

    expect(mod).toBe('import.meta.dirname');
  });

  it('rethrows a non-Error thrown value without crashing the annotator', () => {
    let caught: any;
    try {
      evalModule(`throw { code: 'CUSTOM_THROW' };`, path.join(basepath, 'eval.js'));
    } catch (error) {
      caught = error;
    }

    expect(caught).toEqual({ code: 'CUSTOM_THROW' });
  });

  it('uses Node TypeScript stripping defaults on Node 26', () => {
    jest.isolateModules(() => {
      Object.defineProperty(process.versions, 'node', {
        value: '26.0.0',
      });
      const actualNodeModule = jest.requireActual('node:module');
      const stripTypeScriptTypes = jest.fn((code: string) => code.replace(' as string', ''));
      const moduleNotFoundError = new Error(
        "Cannot find module 'typescript'"
      ) as NodeJS.ErrnoException;
      moduleNotFoundError.code = 'MODULE_NOT_FOUND';

      jest.doMock('node:module', () => ({
        ...actualNodeModule,
        stripTypeScriptTypes,
      }));
      jest.doMock('typescript', () => {
        throw moduleNotFoundError;
      });

      const { evalModule } = require('../load') as typeof import('../load');
      const mod = evalModule(
        `module.exports = { value: 'test' as string };`,
        path.join(basepath, 'eval.ts')
      );

      expect(mod).toEqual({ value: 'test' });
      expect(stripTypeScriptTypes).toHaveBeenCalledTimes(1);
      expect(stripTypeScriptTypes).toHaveBeenCalledWith(expect.any(String));
    });
  });
});
