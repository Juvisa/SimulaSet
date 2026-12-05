import { afterEach, describe, expect, it, vi } from 'vitest';

// Sonnet 4.5 fue retirado por Anthropic el 30/11/2026: el frontend ya no debe
// pedirlo. Sin modelo explícito, el servidor usa el de la operación (Haiku 4.5).
vi.mock('./aiAuth.js', () => ({ getAiAuthHeaders: async () => ({ Authorization: 'Bearer prueba' }) }));
const { callClaude, requestClaude } = await import('./anthropic.js');

const sentBodies = [];
const mockFetch = (text) => vi.fn(async (_url, init) => {
  sentBodies.push(JSON.parse(init.body));
  return { ok: true, status: 200, json: async () => ({ text }) };
});

afterEach(() => { sentBodies.length = 0; vi.unstubAllGlobals(); });

describe('modelo que pide el frontend', () => {
  it('callClaude sin modelo no envía "sonnet" (lo decide el servidor)', async () => {
    vi.stubGlobal('fetch', mockFetch('{"ok":true}'));
    await callClaude('sistema', [{ role: 'user', content: 'x' }], { maxTokens: 3000, operation: 'analyzer_analysis' });
    expect(sentBodies[0]).not.toHaveProperty('model');
    expect(sentBodies[0].operation).toBe('analyzer_analysis');
    expect(sentBodies[0].maxTokens).toBe(3000);
  });

  it('el reintento por JSON inválido tampoco envía "sonnet"', async () => {
    const replies = ['sin json', '{"ok":true}'];
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      sentBodies.push(JSON.parse(init.body));
      return { ok: true, status: 200, json: async () => ({ text: replies.shift() }) };
    }));
    await callClaude('sistema', [{ role: 'user', content: 'x' }], { operation: 'briefing', maxTokens: 2500 });
    expect(sentBodies).toHaveLength(2);
    expect(sentBodies.every((b) => !('model' in b))).toBe(true);
  });

  it('el chat del simulador sigue pidiendo Haiku explícitamente', async () => {
    vi.stubGlobal('fetch', mockFetch('{"ok":true}'));
    await callClaude('sistema', [{ role: 'user', content: 'x' }], { model: 'haiku', maxTokens: 800, operation: 'simulator_turn' });
    expect(sentBodies[0].model).toBe('haiku');
  });

  it('requestClaude (extracción desde imagen, SET Engine) no envía modelo', async () => {
    vi.stubGlobal('fetch', mockFetch('texto'));
    await requestClaude({ operation: 'analyzer_extract', messages: [{ role: 'user', content: 'x' }], maxTokens: 2000 });
    expect(sentBodies[0]).not.toHaveProperty('model');
  });
});
