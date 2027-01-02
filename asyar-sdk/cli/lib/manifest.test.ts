import { describe, it, expect, vi, beforeEach } from 'vitest';
import { validateManifest, type AsyarManifest } from './manifest';
import { GATED_PERMISSIONS } from './gatedPermissions';
import * as fs from 'node:fs';

vi.mock('node:fs', () => ({
  existsSync: vi.fn().mockReturnValue(true),
  readFileSync: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(fs.existsSync).mockReset();
  vi.mocked(fs.existsSync).mockReturnValue(true);
});

/**
 * Manifest corpus mirroring the real in-tree shapes (coffee, pomodoro,
 * sdk-playground) so a regression in the validator shows up as a failure
 * against the extensions we actually ship.
 */

const backgroundOnly: AsyarManifest = {
  id: 'org.asyar.test',
  name: 'Test Extension',
  version: '1.0.0',
  description: 'A test extension description that is long enough.',
  author: 'Test Author',
  type: 'extension',
  commands: [
    { id: 'do-thing', name: 'Do Thing', description: 'A background command', mode: 'background' },
  ],
  background: { main: 'dist/worker.js' },
};

const viewOnly: AsyarManifest = {
  id: 'org.asyar.test',
  name: 'Test Extension',
  version: '1.0.0',
  description: 'A test extension description that is long enough.',
  author: 'Test Author',
  type: 'extension',
  commands: [
    {
      id: 'open',
      name: 'Open',
      description: 'Open the view',
      mode: 'view',
      component: 'DefaultView',
    },
  ],
};

const dualMode: AsyarManifest = {
  id: 'org.asyar.test',
  name: 'Test Extension',
  version: '1.0.0',
  description: 'A test extension description that is long enough.',
  author: 'Test Author',
  type: 'extension',
  commands: [
    { id: 'run', name: 'Run', description: 'Headless command', mode: 'background' },
    { id: 'open', name: 'Open', description: 'Open view', mode: 'view', component: 'MainView' },
  ],
  background: { main: 'dist/worker.js' },
};

describe('manifest validation', () => {
  it('accepts network:secrets alongside network', () => {
    expect(
      validateManifest({ ...backgroundOnly, permissions: ['network', 'network:secrets'] }, './'),
    ).toEqual([]);
  });
  it('accepts scoped network:lan alongside network', () => {
    expect(
      validateManifest(
        {
          ...backgroundOnly,
          permissions: ['network', 'network:lan'],
          permissionArgs: { 'network:lan': ['192.168.0.0/16:1400'] },
        },
        './',
      ),
    ).toEqual([]);
  });
  it.each([
    ['missing port', ['speaker.local']],
    ['public literal', ['8.8.8.8:53']],
    ['non-canonical CIDR', ['192.168.1.5/24:1400']],
    ['loopback', ['127.0.0.1:1400']],
    ['link-local', ['169.254.1.2:1400']],
    ['metadata', ['100.100.100.200:80']],
    ['multicast', ['239.255.255.250:1900']],
  ])('rejects invalid network:lan scope: %s', (_label, endpoints) => {
    const errors = validateManifest(
      {
        ...backgroundOnly,
        permissions: ['network', 'network:lan'],
        permissionArgs: { 'network:lan': endpoints },
      },
      './',
    );
    expect(errors.some((error) => error.field === 'permissionArgs.network:lan')).toBe(true);
  });
  it('accepts a background-only extension with background.main', () => {
    const errors = validateManifest(backgroundOnly, './');
    expect(errors).toEqual([]);
  });

  it('accepts a view-only extension without background.main', () => {
    const errors = validateManifest(viewOnly, './');
    expect(errors).toEqual([]);
  });

  it('accepts a dual-mode extension', () => {
    const errors = validateManifest(dualMode, './');
    expect(errors).toEqual([]);
  });

  it('requires mode on every command', () => {
    const manifest = {
      ...viewOnly,
      commands: [{ id: 'x', name: 'X', description: 'no mode' }],
    } as AsyarManifest;
    const errors = validateManifest(manifest, './');
    expect(errors.some((e) => e.field === 'commands[0].mode')).toBe(true);
  });

  it('rejects an unknown mode value', () => {
    const manifest = {
      ...viewOnly,
      commands: [
        { id: 'x', name: 'X', description: 'bad mode', mode: 'no-view' as unknown as 'view' },
      ],
    } as AsyarManifest;
    const errors = validateManifest(manifest, './');
    expect(errors.some((e) => e.field === 'commands[0].mode')).toBe(true);
  });

  it('requires component when mode is view', () => {
    const manifest: AsyarManifest = {
      ...viewOnly,
      commands: [{ id: 'open', name: 'Open', description: 'view without component', mode: 'view' }],
    };
    const errors = validateManifest(manifest, './');
    expect(errors.some((e) => e.field === 'commands[0].component')).toBe(true);
  });

  it('does not require component when mode is background', () => {
    const errors = validateManifest(backgroundOnly, './');
    expect(errors.filter((e) => e.field.includes('component'))).toHaveLength(0);
  });

  it('requires manifest.background.main when any command is mode=background', () => {
    const manifest: AsyarManifest = {
      ...backgroundOnly,
      background: undefined,
    };
    const errors = validateManifest(manifest, './');
    expect(errors.some((e) => e.field === 'background.main')).toBe(true);
  });

  it('requires manifest.background.main when searchable is true', () => {
    const manifest: AsyarManifest = {
      ...viewOnly,
      searchable: true,
    };
    const errors = validateManifest(manifest, './');
    expect(errors.some((e) => e.field === 'background.main')).toBe(true);
  });

  it('accepts background.main with src/worker.ts even if worker.html is missing', async () => {
    const fs = await import('node:fs');
    vi.mocked(fs.existsSync).mockImplementation((p: any) => {
      const pathStr = String(p);
      if (pathStr.endsWith('worker.html')) return false;
      if (pathStr.endsWith('src/worker.ts')) return true;
      if (pathStr.endsWith('vite.config.ts')) return true;
      return true;
    });
    const errors = validateManifest(backgroundOnly, './');
    expect(errors.filter((e) => e.field === 'worker.html')).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  it('accepts view command with src/view.ts even if view.html is missing', async () => {
    const fs = await import('node:fs');
    vi.mocked(fs.existsSync).mockImplementation((p: any) => {
      const pathStr = String(p);
      if (pathStr.endsWith('view.html')) return false;
      if (pathStr.endsWith('src/view.ts')) return true;
      if (pathStr.endsWith('vite.config.ts')) return true;
      return true;
    });
    const errors = validateManifest(viewOnly, './');
    expect(errors.filter((e) => e.field === 'view.html' || e.field === 'view')).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  it('rejects background.main when neither worker.html nor worker source exists', async () => {
    const fs = await import('node:fs');
    vi.mocked(fs.existsSync).mockImplementation((p: any) => {
      const pathStr = String(p);
      if (
        pathStr.endsWith('worker.html') ||
        pathStr.includes('worker') ||
        pathStr.endsWith('dist/worker.js')
      ) {
        return false;
      }
      return true;
    });
    const errors = validateManifest(backgroundOnly, './');
    expect(errors.some((e) => e.field === 'background.main')).toBe(true);
  });

  it('rejects view command when neither view.html nor view source exists', async () => {
    const fs = await import('node:fs');
    vi.mocked(fs.existsSync).mockImplementation((p: any) => {
      const pathStr = String(p);
      if (
        pathStr.endsWith('view.html') ||
        pathStr.includes('view') ||
        pathStr.includes('App.svelte') ||
        pathStr.includes('src/index')
      ) {
        return false;
      }
      return true;
    });
    const errors = validateManifest(viewOnly, './');
    expect(errors.some((e) => e.field === 'view')).toBe(true);
  });

  it('rejects the legacy resultType field', () => {
    const manifest = {
      ...viewOnly,
      commands: [
        {
          id: 'open',
          name: 'Open',
          description: 'view',
          resultType: 'view',
          component: 'DefaultView',
        },
      ],
    } as unknown as AsyarManifest;
    const errors = validateManifest(manifest, './');
    expect(errors.some((e) => e.field === 'commands[0].resultType')).toBe(true);
  });

  it('rejects the legacy manifest.defaultView field', () => {
    const manifest = { ...viewOnly, defaultView: 'DefaultView' } as unknown as AsyarManifest;
    const errors = validateManifest(manifest, './');
    expect(errors.some((e) => e.field === 'defaultView')).toBe(true);
  });

  it('rejects the legacy manifest.main field', () => {
    const manifest = { ...viewOnly, main: 'dist/index.js' } as unknown as AsyarManifest;
    const errors = validateManifest(manifest, './');
    expect(errors.some((e) => e.field === 'main')).toBe(true);
  });

  it('rejects the legacy type values "view" and "result"', () => {
    const asView = { ...viewOnly, type: 'view' } as unknown as AsyarManifest;
    const asResult = { ...viewOnly, type: 'result' } as unknown as AsyarManifest;
    expect(validateManifest(asView, './').some((e) => e.field === 'type')).toBe(true);
    expect(validateManifest(asResult, './').some((e) => e.field === 'type')).toBe(true);
  });

  it('accepts theme type without commands', () => {
    const manifest = {
      id: 'org.asyar.mytheme',
      name: 'My Theme',
      version: '1.0.0',
      description: 'A theme with a long-enough description.',
      author: 'Test Author',
      type: 'theme',
      commands: [],
    } as AsyarManifest;
    const errors = validateManifest(manifest, './');
    expect(errors).toEqual([]);
  });
});

describe('manifest validation — actionable diagnostics', () => {
  it.each(['extension', 'command'])('explains text preferences at %s scope', (scope) => {
    const preferences = [{ name: 'username', title: 'Username', type: 'text' }];
    const manifest = {
      ...viewOnly,
      ...(scope === 'extension' ? { preferences } : {}),
      commands: [{ ...viewOnly.commands[0], ...(scope === 'command' ? { preferences } : {}) }],
    } as unknown as AsyarManifest;
    const field = scope === 'extension' ? 'preferences[0].type' : 'commands[0].preferences[0].type';

    expect(validateManifest(manifest, './')).toEqual([
      {
        field,
        message: expect.stringContaining(
          'Use "type": "textfield" for a text preference; "text" is a command argument type.',
        ),
      },
    ]);
  });

  it('explains textfield arguments without changing their accepted type', () => {
    const manifest = {
      ...viewOnly,
      commands: [{ ...viewOnly.commands[0], arguments: [{ name: 'query', type: 'textfield' }] }],
    } as unknown as AsyarManifest;

    expect(validateManifest(manifest, './')).toEqual([
      {
        field: 'commands[0].arguments[0].type',
        message: expect.stringContaining(
          'Use "type": "text" for a text argument; "textfield" is a preference type.',
        ),
      },
    ]);
    manifest.commands[0].arguments![0].type = 'text';
    expect(validateManifest(manifest, './')).toEqual([]);
  });

  it('accepts textfield preferences at both scopes', () => {
    const preferences = [{ name: 'username', title: 'Username', type: 'textfield' as const }];
    expect(
      validateManifest(
        { ...viewOnly, preferences, commands: [{ ...viewOnly.commands[0], preferences }] },
        './',
      ),
    ).toEqual([]);
  });

  it('keeps the allowed types for unrelated invalid preference types', () => {
    const manifest = {
      ...viewOnly,
      preferences: [{ name: 'username', title: 'Username', type: 'invalid' }],
    } as unknown as AsyarManifest;
    expect(validateManifest(manifest, './')).toEqual([
      {
        field: 'preferences[0].type',
        message:
          "Unknown preference type 'invalid'. Must be one of: textfield, password, number, checkbox, dropdown, appPicker, file, directory, aiModel",
      },
    ]);
  });

  it('accepts aiModel preferences at extension and command scopes', () => {
    const preferences = [
      { name: 'model', title: 'AI Model', type: 'aiModel' as const },
      {
        name: 'fallbackModel',
        title: 'Fallback Model',
        type: 'aiModel' as const,
        default: { providerId: 'openai', modelId: 'gpt-4o' },
      },
    ];
    expect(
      validateManifest(
        { ...viewOnly, preferences, commands: [{ ...viewOnly.commands[0], preferences }] },
        './',
      ),
    ).toEqual([]);
  });

  it.each([
    ['string', 'openai:gpt-4o'],
    ['null', null],
    ['array', ['openai', 'gpt-4o']],
    ['missing providerId', { modelId: 'gpt-4o' }],
    ['empty providerId', { providerId: '   ', modelId: 'gpt-4o' }],
    ['missing modelId', { providerId: 'openai' }],
    ['empty modelId', { providerId: 'openai', modelId: '' }],
  ])('rejects invalid aiModel default (%s)', (_label, badDefault) => {
    const manifest = {
      ...viewOnly,
      preferences: [
        {
          name: 'model',
          title: 'AI Model',
          type: 'aiModel',
          default: badDefault,
        },
      ],
    } as unknown as AsyarManifest;
    expect(validateManifest(manifest, './')).toEqual([
      {
        field: 'preferences[0].default',
        message: 'aiModel default must be an object with non-empty string providerId and modelId',
      },
    ]);
  });

  it.each(['cep endereco', '', 'café', 'cep!', 123, null])(
    'explains the trigger format for %j',
    (trigger) => {
      const manifest = {
        ...viewOnly,
        commands: [{ ...viewOnly.commands[0], trigger }],
      } as unknown as AsyarManifest;
      expect(validateManifest(manifest, './')).toEqual([
        {
          field: 'commands[0].trigger',
          message: expect.stringContaining(
            'must be a single non-empty keyword using only A-Z, a-z, 0-9, "_" or "-" (e.g., "search-cep"); spaces and keyword lists are not allowed',
          ),
        },
      ]);
    },
  );

  it.each([undefined, 'cep', 'Search-CEP', 'search_cep', '123'])(
    'continues accepting trigger %j',
    (trigger) => {
      expect(
        validateManifest({ ...viewOnly, commands: [{ ...viewOnly.commands[0], trigger }] }, './'),
      ).toEqual([]);
    },
  );
});

describe('manifest validation — schedule', () => {
  const scheduled = (
    intervalSeconds: number,
    mode: 'background' | 'view' = 'background',
  ): AsyarManifest => ({
    ...backgroundOnly,
    commands: [
      {
        id: 'tick',
        name: 'Tick',
        description: 'Scheduled tick',
        mode,
        component: mode === 'view' ? 'TickView' : undefined,
        schedule: { intervalSeconds },
      },
    ],
  });

  it('rejects intervalSeconds below 10s floor', () => {
    const errors = validateManifest(scheduled(9), './');
    expect(errors.some((e) => e.message.includes('Minimum schedule interval is 10 seconds'))).toBe(
      true,
    );
  });

  it('accepts intervalSeconds at the 10s floor', () => {
    const errors = validateManifest(scheduled(10), './');
    expect(errors.filter((e) => e.field.includes('schedule'))).toHaveLength(0);
  });

  it('rejects intervalSeconds above 86400s ceiling', () => {
    const errors = validateManifest(scheduled(100000), './');
    expect(
      errors.some((e) => e.message.includes('Maximum schedule interval is 86400 seconds')),
    ).toBe(true);
  });

  it('rejects a scheduled command with mode=view', () => {
    const errors = validateManifest(scheduled(300, 'view'), './');
    expect(
      errors.some((e) => e.message.toLowerCase().includes('scheduled commands must have mode')),
    ).toBe(true);
  });

  it('accepts a valid scheduled background command', () => {
    const errors = validateManifest(scheduled(300), './');
    expect(errors.filter((e) => e.field.includes('schedule'))).toHaveLength(0);
  });
});

describe('manifest validation — seed', () => {
  const withArgs = (args: unknown): AsyarManifest =>
    ({
      ...backgroundOnly,
      commands: [
        { id: 'do-thing', name: 'Do Thing', description: 'x', mode: 'background', arguments: args },
      ],
    }) as unknown as AsyarManifest;

  it('accepts every seed on a normal argument', () => {
    for (const seed of ['none', 'default', 'lastUsed']) {
      const errors = validateManifest(withArgs([{ name: 'q', type: 'text', seed }]), './');
      expect(errors.filter((e) => e.field.includes('arguments'))).toHaveLength(0);
    }
  });

  it('rejects an unknown seed value', () => {
    const errors = validateManifest(withArgs([{ name: 'q', type: 'text', seed: 'always' }]), './');
    expect(errors.some((e) => e.message.includes('seed'))).toBe(true);
  });

  it('rejects a password that asks to be remembered', () => {
    const errors = validateManifest(
      withArgs([{ name: 'secret', type: 'password', seed: 'lastUsed' }]),
      './',
    );
    expect(errors.some((e) => e.message.includes('password'))).toBe(true);
  });

  it('rejects a password with a default', () => {
    const errors = validateManifest(
      withArgs([{ name: 'secret', type: 'password', default: 'hunter2' }]),
      './',
    );
    expect(errors.some((e) => e.message.includes('password'))).toBe(true);
  });

  it('accepts a password with no seed written', () => {
    const errors = validateManifest(withArgs([{ name: 'secret', type: 'password' }]), './');
    expect(errors.filter((e) => e.field.includes('arguments'))).toHaveLength(0);
  });
});

describe('manifest validation — requireAnyOf', () => {
  const withGroup = (group: unknown, args: unknown): AsyarManifest =>
    ({
      ...backgroundOnly,
      commands: [
        {
          id: 'caffeinate-for',
          name: 'Caffeinate For',
          description: 'Needs some duration',
          mode: 'background',
          requireAnyOf: group,
          arguments: args,
        },
      ],
    }) as unknown as AsyarManifest;

  const DURATION = [
    { name: 'hours', type: 'number', default: 0 },
    { name: 'minutes', type: 'number', default: 0 },
  ];

  it('accepts a group over two optional arguments', () => {
    const errors = validateManifest(withGroup(['hours', 'minutes'], DURATION), './');
    expect(errors.filter((e) => e.field.includes('requireAnyOf'))).toHaveLength(0);
  });

  it('rejects a group naming an argument the command does not declare', () => {
    const errors = validateManifest(withGroup(['hours', 'nope'], DURATION), './');
    expect(errors.some((e) => e.field.includes('requireAnyOf') && e.message.includes('nope'))).toBe(
      true,
    );
  });

  it('rejects a single-member group', () => {
    const errors = validateManifest(withGroup(['hours'], DURATION), './');
    expect(errors.some((e) => e.field.includes('requireAnyOf'))).toBe(true);
  });

  it('rejects a member that is also required', () => {
    const args = [{ name: 'hours', type: 'number', required: true }, DURATION[1]];
    const errors = validateManifest(withGroup(['hours', 'minutes'], args), './');
    expect(
      errors.some((e) => e.field.includes('requireAnyOf') && e.message.includes('required')),
    ).toBe(true);
  });
});

describe('manifest validation — command arguments', () => {
  const base = (args: unknown): AsyarManifest => ({
    ...backgroundOnly,
    commands: [
      {
        id: 'do-thing',
        name: 'Do Thing',
        description: 'Takes arguments',
        mode: 'background',
        arguments: args as AsyarManifest['commands'][number]['arguments'],
      },
    ],
  });

  it('accepts a single valid text argument', () => {
    const m = base([{ name: 'query', type: 'text', placeholder: 'Search', required: true }]);
    const errors = validateManifest(m, './');
    expect(errors.filter((e) => e.field.includes('arguments'))).toHaveLength(0);
  });

  it('accepts text / number / password argument types', () => {
    const m = base([
      { name: 'q', type: 'text', placeholder: 'q', required: true },
      { name: 'n', type: 'number', placeholder: 'n' },
      { name: 'p', type: 'password', placeholder: 'p' },
    ]);
    const errors = validateManifest(m, './');
    expect(errors.filter((e) => e.field.includes('arguments'))).toHaveLength(0);
  });

  it('accepts dropdown with data options', () => {
    const m = base([
      {
        name: 'lang',
        type: 'dropdown',
        placeholder: 'Language',
        data: [
          { value: 'en', title: 'English' },
          { value: 'es', title: 'Spanish' },
        ],
      },
    ]);
    const errors = validateManifest(m, './');
    expect(errors.filter((e) => e.field.includes('arguments'))).toHaveLength(0);
  });

  it('rejects more than 3 arguments per command', () => {
    const m = base([
      { name: 'a', type: 'text' },
      { name: 'b', type: 'text' },
      { name: 'c', type: 'text' },
      { name: 'd', type: 'text' },
    ]);
    const errors = validateManifest(m, './');
    expect(errors.some((e) => e.message.includes('at most 3'))).toBe(true);
  });

  it('rejects duplicate argument names', () => {
    const m = base([
      { name: 'q', type: 'text' },
      { name: 'q', type: 'number' },
    ]);
    const errors = validateManifest(m, './');
    expect(errors.some((e) => e.message.toLowerCase().includes('duplicate'))).toBe(true);
  });

  it('rejects invalid argument name characters', () => {
    const m = base([{ name: '1bad-name', type: 'text' }]);
    const errors = validateManifest(m, './');
    expect(errors.some((e) => e.field.includes('arguments[0].name'))).toBe(true);
  });

  it('rejects unknown argument type', () => {
    const m = base([{ name: 'x', type: 'checkbox' }]);
    const errors = validateManifest(m, './');
    expect(errors.some((e) => e.field.includes('arguments[0].type'))).toBe(true);
  });

  it('rejects dropdown with missing data[]', () => {
    const m = base([{ name: 'lang', type: 'dropdown' }]);
    const errors = validateManifest(m, './');
    expect(errors.some((e) => e.field.includes('arguments[0].data'))).toBe(true);
  });

  it('rejects dropdown with empty data[]', () => {
    const m = base([{ name: 'lang', type: 'dropdown', data: [] }]);
    const errors = validateManifest(m, './');
    expect(errors.some((e) => e.field.includes('arguments[0].data'))).toBe(true);
  });

  it('rejects dropdown option missing value or title', () => {
    const m = base([
      {
        name: 'lang',
        type: 'dropdown',
        data: [{ value: 'en' }, { title: 'Nope' }],
      },
    ]);
    const errors = validateManifest(m, './');
    expect(errors.some((e) => e.field.includes('arguments[0].data[0]'))).toBe(true);
    expect(errors.some((e) => e.field.includes('arguments[0].data[1]'))).toBe(true);
  });

  it('rejects default not in dropdown data[]', () => {
    const m = base([
      {
        name: 'lang',
        type: 'dropdown',
        default: 'de',
        data: [
          { value: 'en', title: 'English' },
          { value: 'es', title: 'Spanish' },
        ],
      },
    ]);
    const errors = validateManifest(m, './');
    expect(errors.some((e) => e.field.includes('arguments[0].default'))).toBe(true);
  });

  it('rejects number default that is not a number', () => {
    const m = base([{ name: 'n', type: 'number', default: 'not-a-number' }]);
    const errors = validateManifest(m, './');
    expect(errors.some((e) => e.field.includes('arguments[0].default'))).toBe(true);
  });

  it('rejects text default that is not a string', () => {
    const m = base([{ name: 't', type: 'text', default: 42 }]);
    const errors = validateManifest(m, './');
    expect(errors.some((e) => e.field.includes('arguments[0].default'))).toBe(true);
  });

  it('rejects required argument following optional argument', () => {
    const m = base([
      { name: 'a', type: 'text', required: false },
      { name: 'b', type: 'text', required: true },
    ]);
    const errors = validateManifest(m, './');
    expect(
      errors.some(
        (e) => e.message.toLowerCase().includes('required') && e.field.includes('arguments[1]'),
      ),
    ).toBe(true);
  });

  it('accepts required-then-optional ordering', () => {
    const m = base([
      { name: 'a', type: 'text', required: true },
      { name: 'b', type: 'text', required: false },
    ]);
    const errors = validateManifest(m, './');
    expect(errors.filter((e) => e.field.includes('arguments'))).toHaveLength(0);
  });

  it('accepts commands without arguments (no regression)', () => {
    const errors = validateManifest(backgroundOnly, './');
    expect(errors).toEqual([]);
  });
});

describe('manifest validation — searchBarAccessory', () => {
  const withAccessory = (
    accessory: unknown,
    mode: 'view' | 'background' = 'view',
  ): AsyarManifest => ({
    ...viewOnly,
    commands: [
      {
        id: 'open',
        name: 'Open',
        description: 'Open the view',
        mode,
        component: mode === 'view' ? 'DefaultView' : undefined,
        searchBarAccessory: accessory as AsyarManifest['commands'][number]['searchBarAccessory'],
      },
    ],
  });

  it('accepts a well-formed dropdown accessory', () => {
    const m = withAccessory({
      type: 'dropdown',
      default: 'all',
      options: [
        { value: 'all', title: 'All' },
        { value: 'text', title: 'Text' },
      ],
    });
    const errors = validateManifest(m, './');
    expect(errors.filter((e) => e.field.includes('searchBarAccessory'))).toHaveLength(0);
  });

  it.each(['all', 'app', 'safari', 'empty', 'apps', 'browsers', 'missing'])(
    'validates default %s across nested options',
    (defaultValue) => {
      const m = withAccessory({
        type: 'dropdown',
        default: defaultValue,
        options: [
          { value: 'all', title: 'All' },
          { value: 'empty', title: 'Empty children', children: [] },
          {
            value: 'apps',
            title: 'Apps',
            children: [
              { value: 'app', title: 'App' },
              {
                value: 'browsers',
                title: 'Browsers',
                children: [{ value: 'safari', title: 'Safari' }],
              },
            ],
          },
        ],
      });
      const errors = validateManifest(m, './');
      expect(errors.filter((e) => e.field.includes('searchBarAccessory.default'))).toHaveLength(
        ['apps', 'browsers', 'missing'].includes(defaultValue) ? 1 : 0,
      );
    },
  );

  it('accepts a dropdown accessory without a default', () => {
    const m = withAccessory({
      type: 'dropdown',
      options: [{ value: 'all', title: 'All' }],
    });
    const errors = validateManifest(m, './');
    expect(errors.filter((e) => e.field.includes('searchBarAccessory'))).toHaveLength(0);
  });

  it('rejects empty options array', () => {
    const m = withAccessory({ type: 'dropdown', options: [] });
    const errors = validateManifest(m, './');
    expect(errors.some((e) => e.field.includes('searchBarAccessory.options'))).toBe(true);
  });

  it('rejects missing options field', () => {
    const m = withAccessory({ type: 'dropdown' });
    const errors = validateManifest(m, './');
    expect(errors.some((e) => e.field.includes('searchBarAccessory.options'))).toBe(true);
  });

  it('rejects default not in options', () => {
    const m = withAccessory({
      type: 'dropdown',
      default: 'missing',
      options: [{ value: 'all', title: 'All' }],
    });
    const errors = validateManifest(m, './');
    expect(errors.some((e) => e.field.includes('searchBarAccessory.default'))).toBe(true);
  });

  it('rejects type other than dropdown', () => {
    const m = withAccessory({ type: 'search', options: [] });
    const errors = validateManifest(m, './');
    expect(errors.some((e) => e.field.includes('searchBarAccessory.type'))).toBe(true);
  });

  it('rejects option with non-string value or title', () => {
    const mNumValue = withAccessory({
      type: 'dropdown',
      options: [{ value: 42, title: 'Forty-two' }],
    });
    expect(
      validateManifest(mNumValue, './').some((e) =>
        e.field.includes('searchBarAccessory.options[0]'),
      ),
    ).toBe(true);

    const mNullTitle = withAccessory({
      type: 'dropdown',
      options: [{ value: 'x', title: null }],
    });
    expect(
      validateManifest(mNullTitle, './').some((e) =>
        e.field.includes('searchBarAccessory.options[0]'),
      ),
    ).toBe(true);
  });

  it('rejects searchBarAccessory on mode=background', () => {
    const m: AsyarManifest = {
      ...backgroundOnly,
      commands: [
        {
          id: 'do-thing',
          name: 'Do Thing',
          description: 'A background command',
          mode: 'background',
          searchBarAccessory: {
            type: 'dropdown',
            options: [{ value: 'a', title: 'A' }],
          },
        } as AsyarManifest['commands'][number],
      ],
    };
    const errors = validateManifest(m, './');
    expect(
      errors.some(
        (e) => e.field.includes('searchBarAccessory') && e.message.toLowerCase().includes('view'),
      ),
    ).toBe(true);
  });

  it('accepts searchBarAccessory on mode=view', () => {
    const m = withAccessory(
      {
        type: 'dropdown',
        options: [{ value: 'a', title: 'A' }],
      },
      'view',
    );
    const errors = validateManifest(m, './');
    expect(errors).toEqual([]);
  });
});

describe('manifest validation — footerUnderlay', () => {
  const withUnderlay = (footerUnderlay: unknown, mode: 'view' | 'background'): AsyarManifest => ({
    ...viewOnly,
    commands: [
      {
        id: 'open',
        name: 'Open',
        description: 'Open the view',
        mode,
        component: mode === 'view' ? 'DefaultView' : undefined,
        footerUnderlay: footerUnderlay as boolean,
      },
    ],
  });
  const underlayErrors = (m: AsyarManifest) =>
    validateManifest(m, './').filter((e) => e.field.includes('footerUnderlay'));

  it('accepts footerUnderlay on mode=view', () => {
    expect(underlayErrors(withUnderlay(true, 'view'))).toEqual([]);
  });

  it('rejects footerUnderlay on mode=background', () => {
    expect(underlayErrors(withUnderlay(true, 'background'))).toHaveLength(1);
  });

  it('rejects a non-boolean footerUnderlay', () => {
    expect(underlayErrors(withUnderlay('yes', 'view'))).toHaveLength(1);
  });
});

describe('manifest validation — permissions', () => {
  // GATED_PERMISSIONS is generated from the launcher's Rust permissions.rs
  // gate (see scripts/generate-gated-permissions.mjs). If the launcher gates
  // a permission slug, the validator must accept it — otherwise authors who
  // declare the right permission can't publish.
  for (const perm of GATED_PERMISSIONS) {
    it(`accepts the launcher-gated permission "${perm}"`, () => {
      const m: AsyarManifest = {
        ...viewOnly,
        permissions:
          perm === 'network:lan' || perm === 'network:loopback' ? ['network', perm] : [perm],
      };
      const errors = validateManifest(m, './');
      expect(
        errors.filter((e) => e.field === 'permissions'),
        `expected no permissions error for "${perm}"`,
      ).toEqual([]);
    });
  }

  it('still rejects an unknown permission slug', () => {
    const m: AsyarManifest = {
      ...viewOnly,
      permissions: ['definitely:not-a-real-permission'],
    };
    const errors = validateManifest(m, './');
    expect(
      errors.some(
        (e) =>
          e.field === 'permissions' &&
          e.message.includes('"definitely:not-a-real-permission" is not a valid permission'),
      ),
    ).toBe(true);
  });
});

describe('manifest validation — icon object form', () => {
  const withIcons = (icon: unknown, cmdIcon?: unknown, asyarSdk = '^4.17.0'): AsyarManifest =>
    ({
      ...viewOnly,
      asyarSdk,
      icon,
      commands: [{ ...viewOnly.commands[0], icon: cmdIcon }],
    }) as AsyarManifest;
  const iconErrors = (m: AsyarManifest) =>
    validateManifest(m, './').filter((e) => e.field.includes('icon') || e.field === 'asyarSdk');

  it('accepts the string and both object forms', () => {
    expect(iconErrors(withIcons('icon:timer', '⏱️'))).toEqual([]);
    expect(
      iconErrors(
        withIcons(
          { source: 'a.png', dark: 'b.png', tint: true },
          { glyph: 'timer', color: 'teal' },
        ),
      ),
    ).toEqual([]);
  });

  it('rejects mixed and incomplete object forms', () => {
    expect(iconErrors(withIcons({ source: 'a.png', glyph: 'timer' }))[0].message).toContain(
      'not both',
    );
    expect(iconErrors(withIcons({ dark: 'b.png' }))[0].field).toBe('icon.source');
    expect(iconErrors(withIcons({ glyph: '   ', color: 'teal' }))[0].field).toBe('icon.glyph');
    expect(iconErrors(withIcons(undefined, { glyph: 'timer', color: 'mauve' }))[0].field).toBe(
      'commands[0].icon.color',
    );
    expect(iconErrors(withIcons({ source: 'a.png', size: 2 }))[0].message).toContain('size');
  });

  it('needs an asyarSdk that reads the object form', () => {
    const err = iconErrors(withIcons({ glyph: 'timer', color: 'red' }, undefined, '^4.16.0'));
    expect(err).toHaveLength(1);
    expect(err[0].field).toBe('asyarSdk');
    expect(iconErrors(withIcons('icon:timer', undefined, '^4.16.0'))).toEqual([]);
  });
});

describe('manifest validation — runtimes', () => {
  it('absent runtimes field is legal (no regression on existing manifests)', () => {
    const errors = validateManifest(viewOnly, './');
    expect(errors.filter((e) => e.field === 'runtimes')).toEqual([]);
  });

  it('accepts every known runtime name', () => {
    const m: AsyarManifest = { ...viewOnly, runtimes: ['bun', 'uv', 'claude'] };
    const errors = validateManifest(m, './');
    expect(errors.filter((e) => e.field === 'runtimes')).toEqual([]);
  });

  it('rejects an unknown runtime name', () => {
    const m: AsyarManifest = { ...viewOnly, runtimes: ['ffmpeg'] };
    const errors = validateManifest(m, './');
    expect(
      errors.some(
        (e) => e.field === 'runtimes' && e.message.includes('"ffmpeg" is not a valid runtime'),
      ),
    ).toBe(true);
  });

  it('suggests the closest known runtime name on a near-miss typo', () => {
    const m: AsyarManifest = { ...viewOnly, runtimes: ['bnu'] };
    const errors = validateManifest(m, './');
    const err = errors.find((e) => e.field === 'runtimes');
    expect(err?.message).toContain('Did you mean "bun"?');
  });

  describe('walkthrough contributions', () => {
    const withTasks = (walkthrough: AsyarManifest['walkthrough']): AsyarManifest => ({
      ...viewOnly,
      walkthrough,
    });

    it('accepts a manifest with no walkthrough at all', () => {
      expect(validateManifest(viewOnly, './')).toEqual([]);
    });

    it('accepts every completion rule type', () => {
      const errors = validateManifest(
        withTasks([
          { id: 'a', title: 'A', completion: { type: 'launch', target: 'cmd_x_*' } },
          {
            id: 'b',
            title: 'B',
            completion: { type: 'count', target: 'cmd_x_*', distinctDays: 3 },
          },
          { id: 'c', title: 'C', completion: { type: 'state', probe: 'snippets.count' } },
          { id: 'd', title: 'D', completion: { type: 'manual' } },
        ]),
        './',
      );
      expect(errors).toEqual([]);
    });

    it('rejects a duplicate task id', () => {
      const errors = validateManifest(
        withTasks([
          { id: 'same', title: 'A', completion: { type: 'manual' } },
          { id: 'same', title: 'B', completion: { type: 'manual' } },
        ]),
        './',
      );
      expect(errors.some((e) => e.message.includes('duplicate task id'))).toBe(true);
    });

    it('rejects an id that would break the qualified form', () => {
      const errors = validateManifest(
        withTasks([{ id: 'has space', title: 'A', completion: { type: 'manual' } }]),
        './',
      );
      expect(errors.some((e) => e.field === 'walkthrough[0].id')).toBe(true);
    });

    it('requires a title', () => {
      const errors = validateManifest(
        withTasks([{ id: 'a', title: '  ', completion: { type: 'manual' } }]),
        './',
      );
      expect(errors.some((e) => e.field === 'walkthrough[0].title')).toBe(true);
    });

    it('rejects an unknown completion rule type', () => {
      const errors = validateManifest(
        withTasks([
          {
            id: 'a',
            title: 'A',
            completion: { type: 'whenever' } as unknown as { type: 'manual' },
          },
        ]),
        './',
      );
      expect(errors.some((e) => e.field === 'walkthrough[0].completion.type')).toBe(true);
    });

    it('requires a target on launch and count rules', () => {
      const errors = validateManifest(
        withTasks([
          { id: 'a', title: 'A', completion: { type: 'launch', target: '' } },
          { id: 'b', title: 'B', completion: { type: 'count', target: '  ' } },
        ]),
        './',
      );
      expect(errors.some((e) => e.field === 'walkthrough[0].completion.target')).toBe(true);
      expect(errors.some((e) => e.field === 'walkthrough[1].completion.target')).toBe(true);
    });

    it('requires a probe on state rules', () => {
      const errors = validateManifest(
        withTasks([{ id: 'a', title: 'A', completion: { type: 'state', probe: '' } }]),
        './',
      );
      expect(errors.some((e) => e.field === 'walkthrough[0].completion.probe')).toBe(true);
    });
  });

  describe('linter and command specifications', () => {
    it('rejects duplicate command ids', () => {
      const manifest: AsyarManifest = {
        ...viewOnly,
        commands: [
          { id: 'open', name: 'Open 1', description: 'Open view 1', mode: 'view', component: 'V1' },
          { id: 'open', name: 'Open 2', description: 'Open view 2', mode: 'view', component: 'V2' },
        ],
      };
      const errors = validateManifest(manifest, './');
      expect(
        errors.some((e) => e.field === 'commands[1].id' && e.message.includes('duplicate')),
      ).toBe(true);
    });

    it('rejects invalid command id characters', () => {
      const manifest: AsyarManifest = {
        ...viewOnly,
        commands: [
          {
            id: 'open view!',
            name: 'Open',
            description: 'Open view',
            mode: 'view',
            component: 'V1',
          },
        ],
      };
      const errors = validateManifest(manifest, './');
      expect(errors.some((e) => e.field === 'commands[0].id')).toBe(true);
    });

    it('requires a valid command description', () => {
      const manifest: AsyarManifest = {
        ...viewOnly,
        commands: [{ id: 'open', name: 'Open', description: '', mode: 'view', component: 'V1' }],
      };
      const errors = validateManifest(manifest, './');
      expect(errors.some((e) => e.field === 'commands[0].description')).toBe(true);
    });

    it('lintManifest generates helpful recommendations', async () => {
      const { lintManifest } = await import('./manifest');
      const result = lintManifest(viewOnly, './');
      expect(result.errors).toEqual([]);
      // Should have recommendations for icon, README, sdk, etc.
      expect(Array.isArray(result.warnings)).toBe(true);
    });

    describe('manifest `actions`', () => {
      it('accepts actions on manifest and commands without deprecation warnings', async () => {
        const { lintManifest } = await import('./manifest');
        const manifest = {
          ...viewOnly,
          actions: [{ id: 'a', title: 'A' }],
          commands: [{ ...viewOnly.commands[0], actions: [{ id: 'b', title: 'B' }] }],
        } as unknown as AsyarManifest;
        const result = lintManifest(manifest, './');
        expect(result.warnings.some((w) => w.field.endsWith('actions'))).toBe(false);
        expect(result.errors).toEqual([]);
      });

      it('stays silent for a manifest without actions', async () => {
        const { lintManifest } = await import('./manifest');
        const result = lintManifest(viewOnly, './');
        expect(result.warnings.some((w) => w.field.endsWith('actions'))).toBe(false);
      });
    });

    describe('manifest `webSearchEngines`', () => {
      const validWebSearchManifest: AsyarManifest = {
        id: 'org.asyar.keenable',
        name: 'Keenable Search',
        version: '1.0.0',
        description: 'Fast web search provider',
        author: 'Keenable AI',
        background: { main: 'dist/worker.js' },
        permissions: ['network', 'ai:web-search'],
        commands: [
          {
            id: 'search',
            name: 'Search',
            description: 'Search the web',
            mode: 'background',
          },
        ],
        webSearchEngines: [
          {
            id: 'keenable',
            name: 'Keenable',
            description: 'Fast AI search',
          },
        ],
      };

      it('accepts a valid webSearchEngines declaration', () => {
        const errors = validateManifest(validWebSearchManifest, './');
        expect(errors).toEqual([]);
      });

      it('rejects webSearchEngines when background.main is missing', () => {
        const invalid = {
          ...validWebSearchManifest,
          background: undefined,
          commands: [{ id: 'search', name: 'Search', mode: 'view' as const, component: 'Search' }],
        };
        const errors = validateManifest(invalid, './');
        expect(errors.some((e) => e.field === 'background.main')).toBe(true);
      });

      it('rejects webSearchEngines when network permission is missing', () => {
        const invalid = {
          ...validWebSearchManifest,
          permissions: ['ai:web-search'],
        };
        const errors = validateManifest(invalid, './');
        expect(errors.some((e) => e.field === 'permissions' && e.message.includes('network'))).toBe(
          true,
        );
      });

      it('rejects webSearchEngines when ai:web-search permission is missing', () => {
        const invalid = {
          ...validWebSearchManifest,
          permissions: ['network'],
        };
        const errors = validateManifest(invalid, './');
        expect(
          errors.some((e) => e.field === 'permissions' && e.message.includes('ai:web-search')),
        ).toBe(true);
      });

      it('rejects duplicate engine ids', () => {
        const invalid = {
          ...validWebSearchManifest,
          webSearchEngines: [
            { id: 'engine-1', name: 'Engine 1' },
            { id: 'engine-1', name: 'Engine 2' },
          ],
        };
        const errors = validateManifest(invalid, './');
        expect(errors.some((e) => e.message.includes('duplicate engine id'))).toBe(true);
      });

      it('rejects invalid engine id characters', () => {
        const invalid = {
          ...validWebSearchManifest,
          webSearchEngines: [{ id: 'Invalid ID with Spaces', name: 'Engine' }],
        };
        const errors = validateManifest(invalid, './');
        expect(errors.some((e) => e.field.endsWith('.id'))).toBe(true);
      });

      it('rejects non-http(s) homepage and apiKeyHelpUrl', () => {
        const invalid = {
          ...validWebSearchManifest,
          webSearchEngines: [
            {
              id: 'engine-1',
              name: 'Engine 1',
              homepage: 'ftp://example.com',
              apiKeyHelpUrl: 'javascript:alert(1)',
            },
          ],
        };
        const errors = validateManifest(invalid, './');
        expect(
          errors.some(
            (e) =>
              e.field.endsWith('.homepage') &&
              e.message.includes('must start with http:// or https://'),
          ),
        ).toBe(true);
        expect(
          errors.some(
            (e) =>
              e.field.endsWith('.apiKeyHelpUrl') &&
              e.message.includes('must start with http:// or https://'),
          ),
        ).toBe(true);
      });
    });

    describe('manifest `aiProviders`', () => {
      const validAiProviderManifest: AsyarManifest = {
        id: 'org.asyar.groq',
        name: 'Groq Provider',
        version: '1.0.0',
        description: 'Fast Llama and DeepSeek inference',
        author: 'Groq Cloud',
        background: { main: 'dist/worker.js' },
        permissions: ['network', 'ai:provider'],
        commands: [
          {
            id: 'chat',
            name: 'Chat',
            description: 'Chat with Groq',
            mode: 'background',
          },
        ],
        aiProviders: [
          {
            id: 'groq',
            name: 'Groq',
            description: 'Fast inference on LPUs',
            homepage: 'https://groq.com',
            requiresApiKey: true,
            apiKeyPlaceholder: 'gsk_...',
            apiKeyHelpUrl: 'https://console.groq.com/keys',
            models: [
              { id: 'llama-3.3-70b-versatile', name: 'Llama 3.3 70B', contextWindow: 128000 },
            ],
          },
        ],
      };

      it('accepts a valid aiProviders declaration', () => {
        const errors = validateManifest(validAiProviderManifest, './');
        expect(errors).toEqual([]);
      });

      it('rejects aiProviders when background.main is missing', () => {
        const invalid = {
          ...validAiProviderManifest,
          background: undefined,
          commands: [{ id: 'chat', name: 'Chat', mode: 'view' as const, component: 'Chat' }],
        };
        const errors = validateManifest(invalid, './');
        expect(errors.some((e) => e.field === 'background.main')).toBe(true);
      });

      it('rejects aiProviders when network permission is missing', () => {
        const invalid = {
          ...validAiProviderManifest,
          permissions: ['ai:provider'],
        };
        const errors = validateManifest(invalid, './');
        expect(errors.some((e) => e.field === 'permissions' && e.message.includes('network'))).toBe(
          true,
        );
      });

      it('rejects aiProviders when ai:provider permission is missing', () => {
        const invalid = {
          ...validAiProviderManifest,
          permissions: ['network'],
        };
        const errors = validateManifest(invalid, './');
        expect(
          errors.some((e) => e.field === 'permissions' && e.message.includes('ai:provider')),
        ).toBe(true);
      });

      it('rejects duplicate provider ids', () => {
        const invalid = {
          ...validAiProviderManifest,
          aiProviders: [
            { id: 'groq', name: 'Groq 1' },
            { id: 'groq', name: 'Groq 2' },
          ],
        };
        const errors = validateManifest(invalid, './');
        expect(errors.some((e) => e.message.includes('duplicate provider id'))).toBe(true);
      });

      it('rejects invalid provider id characters', () => {
        const invalid = {
          ...validAiProviderManifest,
          aiProviders: [{ id: 'Invalid ID Spaces', name: 'Groq' }],
        };
        const errors = validateManifest(invalid, './');
        expect(errors.some((e) => e.field.endsWith('.id'))).toBe(true);
      });

      it('rejects non-http(s) homepage and apiKeyHelpUrl', () => {
        const invalid = {
          ...validAiProviderManifest,
          aiProviders: [
            {
              id: 'groq',
              name: 'Groq',
              homepage: 'ftp://example.com',
              apiKeyHelpUrl: 'file:///etc/passwd',
            },
          ],
        };
        const errors = validateManifest(invalid, './');
        expect(
          errors.some(
            (e) =>
              e.field.endsWith('.homepage') &&
              e.message.includes('must start with http:// or https://'),
          ),
        ).toBe(true);
        expect(
          errors.some(
            (e) =>
              e.field.endsWith('.apiKeyHelpUrl') &&
              e.message.includes('must start with http:// or https://'),
          ),
        ).toBe(true);
      });

      it('rejects aiProviders in theme extensions', () => {
        const invalid = {
          ...validAiProviderManifest,
          type: 'theme' as const,
        };
        const errors = validateManifest(invalid, './');
        expect(
          errors.some((e) => e.message.includes('Theme extensions must not declare aiProviders')),
        ).toBe(true);
      });

      it('rejects duplicate model ids within the same provider', () => {
        const invalid = {
          ...validAiProviderManifest,
          aiProviders: [
            {
              id: 'groq',
              name: 'Groq',
              models: [
                { id: 'llama-3.3-70b', name: 'Llama 3.3 70B' },
                { id: 'llama-3.3-70b', name: 'Duplicate Llama' },
              ],
            },
          ],
        };
        const errors = validateManifest(invalid, './');
        expect(errors.some((e) => e.message.includes('duplicate model id "llama-3.3-70b"'))).toBe(
          true,
        );
      });
    });

    describe('webReaders', () => {
      const validWebReaderManifest = {
        id: 'org.example.jina',
        name: 'Jina Reader',
        description: 'Jina Reader Web Scraper Extension',
        version: '1.0.0',
        author: 'Jina AI',
        background: { main: 'dist/worker.js' },
        permissions: ['network', 'ai:web-reader'],
        commands: [
          {
            id: 'read',
            name: 'Read',
            description: 'Read web page as Markdown',
            mode: 'background' as const,
          },
        ],
        webReaders: [
          {
            id: 'jina-reader',
            name: 'Jina Reader',
            description: 'Extracts clean Markdown from any URL with SPA rendering.',
            homepage: 'https://jina.ai/reader',
            requiresApiKey: false,
            apiKeyOptional: true,
            apiKeyPlaceholder: 'jina_...',
            apiKeyHelpUrl: 'https://jina.ai',
            requiresBaseUrl: false,
          },
        ],
      };

      it('accepts a valid webReaders declaration', () => {
        const errors = validateManifest(validWebReaderManifest, './');
        expect(errors).toEqual([]);
      });

      it('rejects webReaders when background.main is missing', () => {
        const invalid = {
          ...validWebReaderManifest,
          background: undefined,
          commands: [{ id: 'read', name: 'Read', mode: 'view' as const, component: 'Read' }],
        };
        const errors = validateManifest(invalid, './');
        expect(errors.some((e) => e.field === 'background.main')).toBe(true);
      });

      it('rejects webReaders when network permission is missing', () => {
        const invalid = {
          ...validWebReaderManifest,
          permissions: ['ai:web-reader'],
        };
        const errors = validateManifest(invalid, './');
        expect(errors.some((e) => e.field === 'permissions' && e.message.includes('network'))).toBe(
          true,
        );
      });

      it('rejects webReaders when ai:web-reader permission is missing', () => {
        const invalid = {
          ...validWebReaderManifest,
          permissions: ['network'],
        };
        const errors = validateManifest(invalid, './');
        expect(
          errors.some((e) => e.field === 'permissions' && e.message.includes('ai:web-reader')),
        ).toBe(true);
      });

      it('rejects duplicate reader ids', () => {
        const invalid = {
          ...validWebReaderManifest,
          webReaders: [
            { id: 'jina-reader', name: 'Jina Reader 1' },
            { id: 'jina-reader', name: 'Jina Reader 2' },
          ],
        };
        const errors = validateManifest(invalid, './');
        expect(errors.some((e) => e.message.includes('duplicate reader id'))).toBe(true);
      });

      it('rejects invalid reader id characters', () => {
        const invalid = {
          ...validWebReaderManifest,
          webReaders: [{ id: 'Invalid ID Spaces', name: 'Jina' }],
        };
        const errors = validateManifest(invalid, './');
        expect(errors.some((e) => e.field.endsWith('.id'))).toBe(true);
      });

      it('rejects non-http(s) homepage and apiKeyHelpUrl', () => {
        const invalid = {
          ...validWebReaderManifest,
          webReaders: [
            {
              id: 'jina-reader',
              name: 'Jina Reader',
              homepage: 'ftp://example.com',
              apiKeyHelpUrl: 'file:///etc/passwd',
            },
          ],
        };
        const errors = validateManifest(invalid, './');
        expect(
          errors.some(
            (e) =>
              e.field.endsWith('.homepage') &&
              e.message.includes('must start with http:// or https://'),
          ),
        ).toBe(true);
        expect(
          errors.some(
            (e) =>
              e.field.endsWith('.apiKeyHelpUrl') &&
              e.message.includes('must start with http:// or https://'),
          ),
        ).toBe(true);
      });

      it('rejects webReaders in theme extensions', () => {
        const invalid = {
          ...validWebReaderManifest,
          type: 'theme' as const,
        };
        const errors = validateManifest(invalid, './');
        expect(
          errors.some((e) => e.message.includes('Theme extensions must not declare webReaders')),
        ).toBe(true);
      });
    });

    describe('manifest `fileSearchProviders`', () => {
      const validFileSearchManifest: AsyarManifest = {
        id: 'org.example.gdrive',
        name: 'Google Drive Search',
        version: '1.0.0',
        description: 'Search Google Drive files',
        author: 'Drive Team',
        background: { main: 'dist/worker.js' },
        permissions: ['network', 'files:search-provider'],
        commands: [
          {
            id: 'search',
            name: 'Search Files',
            description: 'Search Google Drive',
            mode: 'background',
          },
        ],
        fileSearchProviders: [
          {
            id: 'gdrive',
            name: 'Google Drive',
            description: 'Search your Google Docs and files',
            icon: 'icon:google-drive',
            requiresAuth: true,
            defaultEnabled: true,
          },
        ],
      };

      it('accepts a valid fileSearchProviders declaration', () => {
        const errors = validateManifest(validFileSearchManifest, './');
        expect(errors).toEqual([]);
      });

      it('rejects fileSearchProviders when background.main is missing', () => {
        const invalid = {
          ...validFileSearchManifest,
          background: undefined,
          commands: [{ id: 'search', name: 'Search', mode: 'view' as const, component: 'Search' }],
        };
        const errors = validateManifest(invalid, './');
        expect(errors.some((e) => e.field === 'background.main')).toBe(true);
      });

      it('rejects fileSearchProviders when network permission is missing', () => {
        const invalid = {
          ...validFileSearchManifest,
          permissions: ['files:search-provider'],
        };
        const errors = validateManifest(invalid, './');
        expect(errors.some((e) => e.field === 'permissions' && e.message.includes('network'))).toBe(
          true,
        );
      });

      it('rejects fileSearchProviders when files:search-provider permission is missing', () => {
        const invalid = {
          ...validFileSearchManifest,
          permissions: ['network'],
        };
        const errors = validateManifest(invalid, './');
        expect(
          errors.some(
            (e) => e.field === 'permissions' && e.message.includes('files:search-provider'),
          ),
        ).toBe(true);
      });

      it('rejects duplicate file search provider ids', () => {
        const invalid = {
          ...validFileSearchManifest,
          fileSearchProviders: [
            { id: 'gdrive', name: 'Drive 1' },
            { id: 'gdrive', name: 'Drive 2' },
          ],
        };
        const errors = validateManifest(invalid, './');
        expect(errors.some((e) => e.message.includes('duplicate file search provider id'))).toBe(
          true,
        );
      });

      it('rejects invalid provider id characters', () => {
        const invalid = {
          ...validFileSearchManifest,
          fileSearchProviders: [{ id: 'Invalid ID Spaces', name: 'Drive' }],
        };
        const errors = validateManifest(invalid, './');
        expect(errors.some((e) => e.field.endsWith('.id'))).toBe(true);
      });

      it('rejects empty provider name', () => {
        const invalid = {
          ...validFileSearchManifest,
          fileSearchProviders: [{ id: 'gdrive', name: '  ' }],
        };
        const errors = validateManifest(invalid, './');
        expect(errors.some((e) => e.field.endsWith('.name'))).toBe(true);
      });

      it('rejects fileSearchProviders in theme extensions', () => {
        const invalid = {
          ...validFileSearchManifest,
          type: 'theme' as const,
        };
        const errors = validateManifest(invalid, './');
        expect(
          errors.some((e) =>
            e.message.includes('Theme extensions must not declare fileSearchProviders'),
          ),
        ).toBe(true);
      });
    });

    describe('category', () => {
      it('accepts valid canonical categories', () => {
        for (const category of [
          'ai',
          'developer-tools',
          'design-tools',
          'productivity',
          'communication',
          'finance',
          'media',
          'utilities',
          'system',
          'theme',
          'other',
        ]) {
          expect(validateManifest({ ...viewOnly, category }, './')).toEqual([]);
        }
      });

      it('rejects unknown category slugs', () => {
        const errors = validateManifest({ ...viewOnly, category: 'unknown-cat' }, './');
        expect(errors.some((e) => e.field === 'category')).toBe(true);
      });
    });
  });
});
