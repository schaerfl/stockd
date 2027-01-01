// POST /api/recipes/import. Contract: section "Recipes" in
// tests/parity/contract/stock-stores-templates-receipts-ws-demo.md. Reading
// real pages is covered by backend/internal/recipe: this suite has no
// internet, and the server refuses to contact anything local.

import { expect } from 'bun:test';
import { DB_MODES, ParityClient, newHouseholdUser, newUser, parityDescribe, parityTest } from './support';

const PATH = '/api/recipes/import';

parityDescribe('POST /api/recipes/import', () => {
  parityTest('needs a session and a household', async () => {
    expect((await new ParityClient().post(PATH, { url: 'https://example.com' })).status).toBe(401);
    const u = await newUser();
    const res = await u.client.post(PATH, { url: 'https://example.com' });
    expect(res.status).toBe(400);
    expect(res.json).toEqual({ error: 'Join a household first' });
  }, { modes: DB_MODES });

  parityTest('rejects what is no web address', async () => {
    const { client } = await newHouseholdUser();
    const missing = await client.post(PATH, {});
    expect(missing.status).toBe(400);
    expect(missing.json).toMatchObject({ error: 'Validation failed' });
    for (const url of ['file:///etc/passwd', 'ftp://example.com/x', 'https://user:pw@example.com/', 'https://localhost/', 'nonsense']) {
      const res = await client.post(PATH, { url });
      expect(res.status).toBe(400);
      expect(res.json).toEqual({ error: 'Not a valid web address' });
    }
  }, { modes: DB_MODES });

  parityTest('never contacts the local network, and says no more than "could not be loaded"', async () => {
    const { client } = await newHouseholdUser();
    for (const url of ['http://127.0.0.1/health', 'https://127.0.0.1/', 'http://10.0.0.1/', 'http://169.254.169.254/latest', 'http://[::ffff:127.0.0.1]/health', 'http://127.1/health']) {
      const res = await client.post(PATH, { url });
      expect(res.status).toBe(502);
      expect(res.json).toEqual({ error: 'The page could not be loaded' });
    }
  }, { modes: DB_MODES });

  parityTest('the demo answers every link with the same recipe', async () => {
    const res = await new ParityClient().post(PATH, { url: 'https://example.com' });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ title: 'Älplermagronen', servings: 4 });
    expect((res.json as { ingredients: string[] }).ingredients).toHaveLength(10);
  }, { modes: ['demo'] });
});
