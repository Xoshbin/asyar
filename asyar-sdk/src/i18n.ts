export type LocaleCatalog = {
  [key: string]: string | LocaleCatalog;
};

export type LocaleCatalogMap = Record<string, LocaleCatalog>;

export type TranslateParams = Record<string, string | number>;

export type Translator = (key: string, params?: TranslateParams) => string;

function getNestedValue(obj: LocaleCatalog, path: string): string | undefined {
  const parts = path.split('.');
  let current: string | LocaleCatalog | undefined = obj;
  for (const part of parts) {
    if (current == null || typeof current !== 'object') {
      return undefined;
    }
    current = current[part];
  }
  return typeof current === 'string' ? current : undefined;
}

function getLikelyScript(tag: string): string | undefined {
  if (typeof Intl === 'undefined' || typeof Intl.Locale !== 'function') {
    return undefined;
  }
  try {
    return new Intl.Locale(tag).maximize().script;
  } catch {
    return undefined;
  }
}

function stripFromFirst(value: string, delimiter: string): string {
  const idx = value.indexOf(delimiter);
  return idx === -1 ? value : value.slice(0, idx);
}

function normalizeLocaleTag(tag: string): string {
  return stripFromFirst(stripFromFirst(tag.trim(), '.'), '@').replace(/_/g, '-');
}

/**
 * Builds the BCP-47 fallback candidate chain for a locale tag, always ending with `'en'`.
 *
 * Preserves script boundaries for script-split languages (e.g. `zh-TW` -> `zh-Hant`,
 * `zh-CN` -> `zh-Hans`) and normalizes POSIX locale tags (e.g. `zh_CN.UTF-8`).
 */
export function computeLocaleCandidates(locale: string): string[] {
  const normalized = normalizeLocaleTag(locale);
  const candidates: string[] = [];

  const add = (candidate: string): void => {
    if (candidate && !candidates.includes(candidate)) {
      candidates.push(candidate);
    }
  };

  if (normalized) {
    const parts = normalized.split('-').filter(Boolean);
    const requestedScript = getLikelyScript(normalized);

    for (let length = parts.length; length >= 1; length--) {
      const candidate = parts.slice(0, length).join('-');
      const candidateScript = getLikelyScript(candidate);
      const keepsScript = !requestedScript || candidateScript === requestedScript;

      if (length === parts.length || keepsScript) {
        add(candidate);

        if (length === 1 && candidateScript) {
          add(`${candidate}-${candidateScript}`);
        }
      } else {
        add(`${candidate}-${requestedScript}`);
      }
    }
  }

  add('en');

  return candidates;
}

function buildCatalogIndex(catalogs: LocaleCatalogMap): Map<string, LocaleCatalog> {
  const index = new Map<string, LocaleCatalog>();

  for (const [rawKey, catalog] of Object.entries(catalogs)) {
    const normalized = normalizeLocaleTag(rawKey).toLowerCase();
    if (normalized) {
      index.set(normalized, catalog);
    }
  }

  // Portuguese is not script-split, so macrolanguage `pt` aliases `pt-BR`.
  if (index.has('pt-br') && !index.has('pt')) {
    index.set('pt', index.get('pt-br')!);
  }

  // Simplified Chinese (`zh-CN` <-> `zh-Hans`) shares the Hans script catalog.
  if (index.has('zh-cn') && !index.has('zh-hans')) {
    index.set('zh-hans', index.get('zh-cn')!);
  } else if (index.has('zh-hans') && !index.has('zh-cn')) {
    index.set('zh-cn', index.get('zh-hans')!);
  }

  return index;
}

/**
 * Creates a lightweight `t(key, params?)` translator bound to bundled locale catalogs
 * and a dynamic locale getter (typically `() => environment.locale`).
 */
export function createTranslator(catalogs: LocaleCatalogMap, getLocale: () => string): Translator {
  const index = buildCatalogIndex(catalogs);

  return (key: string, params?: TranslateParams): string => {
    const locale = getLocale() || 'en';
    const candidates = computeLocaleCandidates(locale);
    let template: string | undefined;

    for (const candidate of candidates) {
      const catalog = index.get(candidate.toLowerCase());
      if (catalog) {
        template = getNestedValue(catalog, key);
        if (template !== undefined) {
          break;
        }
      }
    }

    if (template === undefined) {
      template = key;
    }

    if (!params) {
      return template;
    }

    return template.replace(/\{(\w+)\}/g, (match, paramKey) => {
      const val = params[paramKey];
      return val !== undefined ? String(val) : match;
    });
  };
}
