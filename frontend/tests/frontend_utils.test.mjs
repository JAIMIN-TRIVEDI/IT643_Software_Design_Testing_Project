import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { validatePasswordStrength, PASSWORD_REQUIREMENTS } from '../src/lib/passwordValidator.js';
import { formatTimer, countWords } from '../src/lib/interviewFormat.js';
import { getRecommendedSections } from '../src/lib/sectionRecommender.js';
import { API_ENDPOINTS, getStoredToken, apiFetch } from '../src/lib/api.js';
import { endSession, startInterview } from '../src/lib/interviewApi.js';

describe('Frontend Pure Utility & API Client Unit Tests', () => {
  const originalLocalStorage = globalThis.localStorage;
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    if (originalLocalStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = originalLocalStorage;
    if (originalFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = originalFetch;
  });

  describe('validatePasswordStrength', () => {
    it('rejects empty or partial passwords and reports unsatisfied rules', () => {
      assert.equal(PASSWORD_REQUIREMENTS.length, 5);
      const empty = validatePasswordStrength('');
      assert.equal(empty.isValid, false);
      assert.equal(empty.errors.length, 5);

      const weak = validatePasswordStrength('abcdef');
      assert.equal(weak.isValid, false);
      assert.equal(weak.criteria.minLength, true);
      assert.equal(weak.criteria.hasUpper, false);
      assert.equal(weak.criteria.hasNumber, false);
      assert.equal(weak.criteria.hasSpecial, false);
    });

    it('accepts strong passwords meeting all five criteria', () => {
      const strong = validatePasswordStrength('PrepBuddy@2026');
      assert.equal(strong.isValid, true);
      assert.equal(strong.errors.length, 0);
    });
  });

  describe('interviewFormat', () => {
    it('formats timers as zero-padded MM:SS', () => {
      assert.equal(formatTimer(0), '00:00');
      assert.equal(formatTimer(65), '01:05');
      assert.equal(formatTimer(600), '10:00');
    });

    it('counts whitespace-delimited words accurately including empty strings', () => {
      assert.equal(countWords(''), 0);
      assert.equal(countWords('   \n\t  '), 0);
      assert.equal(countWords('Distributed caching with Redis'), 4);
    });
  });

  describe('sectionRecommender', () => {
    it('recommends frontend, database, and devops sections from role, resume, and JD skills', () => {
      const result = getRecommendedSections({
        role: 'Full Stack Developer',
        resumeDoc: { parsedData: { skills: { cloud: ['Docker', 'AWS'] } } },
        jdDoc: { parsedData: { required_skills: ['PostgreSQL', 'TypeScript'] } }
      });

      assert.ok(Array.isArray(result.recommendedIds));
      assert.ok(Array.isArray(result.recommendedSections));
      assert.ok(result.recommendedIds.includes('fullstack_dev'));
      assert.ok(result.recommendedIds.includes('dbms_sql'));
      assert.ok(result.recommendedIds.includes('cloud_devops'));
      assert.equal(result.recommendedSections.length, result.recommendedIds.length);
    });

    it('falls back to core engineering benchmark recommendations on empty inputs', () => {
      const result = getRecommendedSections({});
      assert.equal(result.basisLabel, 'Core Engineering Benchmark');
      assert.deepEqual(result.recommendedIds, [
        'programming_oop',
        'dsa',
        'dbms_sql',
        'scenario_based',
        'general_hr'
      ]);
      assert.equal(result.recommendedSections.length, 5);
    });
  });

  describe('api & interviewApi contracts', () => {
    it('resolves PrepBuddy token first and falls back to legacy PrepNova token key', () => {
      const store = new Map();
      globalThis.localStorage = {
        getItem: (k) => (store.has(k) ? store.get(k) : null)
      };

      assert.equal(getStoredToken(), null);
      store.set('prepNova_token', 'legacy_tok');
      assert.equal(getStoredToken(), 'legacy_tok');

      store.set('prepbuddy_token', 'new_tok');
      assert.equal(getStoredToken(), 'new_tok');
    });

    it('defines INTERVIEW_END and dispatches authenticated DELETE / POST requests cleanly', async () => {
      const calls = [];
      globalThis.localStorage = {
        getItem: (k) => (k === 'prepbuddy_token' ? 'jwt_abc' : null)
      };
      globalThis.fetch = async (url, init) => {
        calls.push({ url, init });
        return {
          ok: true,
          headers: { get: () => 'application/json' },
          json: async () => ({ ended: true, completed: true })
        };
      };

      assert.equal(typeof API_ENDPOINTS.INTERVIEW_END, 'function');
      const endRes = await endSession('sess_42');
      assert.equal(endRes.completed, true);
      assert.match(calls[0].url, /\/api\/interview\/sess_42$/);
      assert.equal(calls[0].init.method, 'DELETE');
      assert.equal(calls[0].init.headers.Authorization, 'Bearer jwt_abc');

      await startInterview({ role: 'QA Engineer' });
      assert.match(calls[1].url, /\/api\/interview\/start$/);
      assert.equal(calls[1].init.method, 'POST');
    });

    it('throws normalized error when response fails', async () => {
      globalThis.localStorage = { getItem: () => null };
      globalThis.fetch = async () => ({
        ok: false,
        status: 400,
        headers: { get: () => 'application/json' },
        json: async () => ({ error: 'Invalid interview payload' })
      });

      await assert.rejects(
        () => apiFetch('/api/interview/start', { method: 'POST', body: '{}' }),
        (err) => err.status === 400 && err.message === 'Invalid interview payload'
      );
    });
  });
});
// Expanded frontend utility and API contract tests
