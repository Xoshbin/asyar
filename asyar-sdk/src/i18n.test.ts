import { describe, it, expect } from 'vitest';
import { computeLocaleCandidates, createTranslator } from './i18n';

describe('asyar-sdk/i18n', () => {
  describe('computeLocaleCandidates', () => {
    it('keeps script boundaries for Chinese locales', () => {
      expect(computeLocaleCandidates('zh-Hans-CN')).toEqual(['zh-Hans-CN', 'zh-Hans', 'zh', 'en']);
      expect(computeLocaleCandidates('zh-CN')).toEqual(['zh-CN', 'zh', 'zh-Hans', 'en']);
      expect(computeLocaleCandidates('zh-SG')).toEqual(['zh-SG', 'zh', 'zh-Hans', 'en']);
      expect(computeLocaleCandidates('zh-TW')).toEqual(['zh-TW', 'zh-Hant', 'en']);
      expect(computeLocaleCandidates('zh-HK')).toEqual(['zh-HK', 'zh-Hant', 'en']);
      expect(computeLocaleCandidates('zh-Hant')).toEqual(['zh-Hant', 'en']);
    });

    it('normalizes POSIX locale tags', () => {
      expect(computeLocaleCandidates('zh_CN.UTF-8')).toEqual(['zh-CN', 'zh', 'zh-Hans', 'en']);
      expect(computeLocaleCandidates('zh_TW.UTF-8')).toEqual(['zh-TW', 'zh-Hant', 'en']);
      expect(computeLocaleCandidates('pt_BR.UTF-8')).toEqual(['pt-BR', 'pt', 'pt-Latn', 'en']);
      expect(computeLocaleCandidates('fr_FR.UTF-8')).toEqual(['fr-FR', 'fr', 'fr-Latn', 'en']);
    });

    it('falls back to en for empty locale', () => {
      expect(computeLocaleCandidates('')).toEqual(['en']);
    });
  });

  describe('createTranslator', () => {
    const catalogs = {
      en: {
        title: 'Notes',
        empty: 'No notes yet',
        count: '{count} notes',
      },
      fr: {
        title: 'Notes (FR)',
        count: '{count} notes (FR)',
      },
      'pt-BR': {
        title: 'Notas',
      },
      'zh-CN': {
        title: '笔记',
      },
      'zh-Hant': {
        title: '筆記',
      },
    };

    it('translates keys using the active locale getter and interpolates params', () => {
      let locale = 'fr-CA';
      const t = createTranslator(catalogs, () => locale);

      expect(t('title')).toBe('Notes (FR)');
      expect(t('count', { count: 5 })).toBe('5 notes (FR)');
      // Missing in fr -> falls back to en
      expect(t('empty')).toBe('No notes yet');

      locale = 'pt';
      expect(t('title')).toBe('Notas');

      locale = 'zh-SG';
      expect(t('title')).toBe('笔记');

      locale = 'zh-TW';
      expect(t('title')).toBe('筆記');
    });

    it('returns the key itself when missing in all catalogs', () => {
      const t = createTranslator(catalogs, () => 'en');
      expect(t('missing.key')).toBe('missing.key');
    });

    it('preserves unmatched placeholders', () => {
      const t = createTranslator(catalogs, () => 'en');
      expect(t('count', {})).toBe('{count} notes');
    });
  });
});
