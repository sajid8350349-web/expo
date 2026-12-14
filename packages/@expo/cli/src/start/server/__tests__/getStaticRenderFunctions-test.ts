import { _freeModule, evalModule } from '@expo/require-utils';
import path from 'node:path';

import { evalMetroNoHandling } from '../getStaticRenderFunctions';
import { withMetroModules } from '../metro/metroModules';

jest.mock('@expo/require-utils', () => ({
  _freeModule: jest.fn(),
  evalModule: jest.fn(() => ({})),
}));
jest.mock('../serverLogLikeMetro', () => ({
  augmentLogs: jest.fn(),
}));

const flatMap = {
  version: 3,
  sources: ['/app/a.ts', '/app/b.ts'],
  names: [],
  mappings: 'AAAA;ACAA',
};

function evaluatedSourceMap(): unknown {
  const options = jest.mocked(evalModule).mock.calls.at(-1)?.[2];
  return options?.sourceMap == null ? options?.sourceMap : JSON.parse(options.sourceMap);
}

beforeEach(() => {
  jest.mocked(evalModule).mockClear();
});

test('flattens an index source map before evaluating the bundle', () => {
  const indexMap = {
    version: 3,
    sections: [
      {
        offset: { line: 0, column: 0 },
        map: { version: 3, sources: ['/app/a.ts'], names: [], mappings: 'AAAA' },
      },
      {
        offset: { line: 1, column: 0 },
        map: { version: 3, sources: ['/app/b.ts'], names: [], mappings: 'AAAA' },
      },
    ],
  };
  evalMetroNoHandling('/app', 'a;\nb;', '/app/bundle.js', JSON.stringify(indexMap));
  expect(evaluatedSourceMap()).toMatchObject(flatMap);
});

test('passes a flat source map through unchanged', () => {
  evalMetroNoHandling('/app', 'a;\nb;', '/app/bundle.js', JSON.stringify(flatMap));
  expect(evaluatedSourceMap()).toEqual(flatMap);
});

test('evaluates without a source map', () => {
  evalMetroNoHandling('/app', 'a;', '/app/bundle.js');
  expect(evaluatedSourceMap()).toBeUndefined();
});

test('resolves external modules from the project root before the bundle directory', () => {
  evalMetroNoHandling('/app', 'a;', '/elsewhere/node_modules/pkg/bundle.js');
  const options = jest.mocked(evalModule).mock.calls.at(-1)?.[2];
  expect(options?.paths?.[0]).toBe(path.join('/app', 'node_modules'));
});

test('clears only the evaluated Metro registry after the last use', async () => {
  const globals = globalThis as Record<string, unknown>;
  const shared = jest.fn();
  const clear = jest.fn();
  globals.test__c = shared;
  jest.mocked(evalModule).mockImplementationOnce(() => {
    globals.test__c = clear;
    globals.test__registerSegment = () => {};
    return {};
  });
  try {
    await withMetroModules(async () => {
      evalMetroNoHandling('/app', '', '/app/bundle.js', undefined, 'test');
      expect(clear).not.toHaveBeenCalled();
    });
    expect(clear).toHaveBeenCalledTimes(1);
    expect(globals.test__registerSegment).toBeUndefined();
    expect(globals.test__c).toBe(shared);
    await withMetroModules(async () =>
      evalMetroNoHandling('/app', '', '/app/chunk.js', undefined, 'test')
    );
    expect(shared).not.toHaveBeenCalled();
  } finally {
    delete globals.test__c;
    delete globals.test__registerSegment;
  }
});

test('continues cleanup after a disposer throws and preserves the request error', async () => {
  jest.mocked(_freeModule).mockImplementationOnce(() => {
    throw new Error('cleanup failed');
  });
  const second = {};
  await expect(
    withMetroModules(async () => {
      evalMetroNoHandling('/app', '', '/app/first.js');
      jest.mocked(evalModule).mockReturnValueOnce(second);
      evalMetroNoHandling('/app', '', '/app/second.js');
      throw new Error('request failed');
    })
  ).rejects.toThrow('request failed');
  expect(jest.mocked(_freeModule).mock.lastCall?.[0]).toBe(second);
});
