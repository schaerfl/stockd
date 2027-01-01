// /api/barcodes/:code. Contract: section "Barcodes" in
// tests/parity/contract/stock-stores-templates-receipts-ws-demo.md. The lookup
// itself is covered by backend/internal/product: this suite has no internet
// and runs with PRODUCT_LOOKUP=off.

import { expect } from 'bun:test';
import { DB_MODES, ParityClient, newHouseholdUser, newUser, parityDescribe, parityTest } from './support';

const NUTELLA = '3017620422003';
const path = (code: string) => `/api/barcodes/${code}`;

parityDescribe('/api/barcodes/:code', () => {
  parityTest('needs a session and a household', async () => {
    const guest = new ParityClient();
    expect((await guest.get(path(NUTELLA))).status).toBe(401);
    expect((await guest.put(path(NUTELLA), { name: 'X' })).status).toBe(401);
    const { client } = await newUser();
    for (const res of [await client.get(path(NUTELLA)), await client.put(path(NUTELLA), { name: 'X' })]) {
      expect(res.status).toBe(403);
      expect(res.json).toEqual({ error: 'Forbidden' });
    }
  });

  parityTest('rejects what is no product code', async () => {
    const { client } = await newHouseholdUser();
    for (const code of ['3017620422004', '00000000', '123456789', '0000000000000']) {
      for (const res of [await client.get(path(code)), await client.put(path(code), { name: 'X' })]) {
        expect(res.status).toBe(400);
        expect(res.json).toEqual({ error: 'Not a product barcode' });
      }
    }
    for (const code of ['1234567', '30176204220031', '301762042200x']) expect((await client.get(path(code))).status).toBe(404);
  });

  parityTest('remembers a name for the household, the last one wins', async () => {
    const { client } = await newHouseholdUser();
    const unknown = await client.get(path(NUTELLA));
    expect(unknown.status).toBe(404);
    expect(unknown.json).toEqual({ error: 'Unknown barcode' });
    for (const [sent, kept] of [['Nutella', 'Nutella'], [' <b>Schokocreme</b> ', 'Schokocreme']]) {
      const put = await client.put(path(NUTELLA), { name: sent });
      expect(put.status).toBe(200);
      expect(put.json).toEqual({ ok: true });
      expect((await client.get(path(NUTELLA))).json).toEqual({ code: NUTELLA, source: 'household', name: kept, brand: '', generic: '', amount: '' });
    }
    // Another household has its own names.
    const other = await newHouseholdUser();
    expect((await other.client.get(path(NUTELLA))).status).toBe(404);
  });

  parityTest('a UPC and its EAN-13 are the same product', async () => {
    const { client } = await newHouseholdUser();
    await client.put(path('036000291452'), { name: 'Tissues' });
    expect((await client.get(path('0036000291452'))).json).toMatchObject({ code: '0036000291452', name: 'Tissues' });
  });

  parityTest('needs a name of 1 to 200 characters', async () => {
    const { client } = await newHouseholdUser();
    for (const body of [{}, { name: '' }, { name: 5 }, { name: 'x'.repeat(201) }]) {
      const res = await client.put(path(NUTELLA), body);
      expect(res.status).toBe(400);
      expect(res.json).toMatchObject({ error: 'Validation failed' });
    }
    const blank = await client.put(path(NUTELLA), { name: '<i></i>' });
    expect(blank.status).toBe(400);
    expect(blank.json).toEqual({ error: 'Name is required' });
    expect((await client.get(path(NUTELLA))).status).toBe(404);
  });
}, { modes: DB_MODES });

parityDescribe('/api/barcodes/:code in the demo', () => {
  parityTest('every code is the same product', async () => {
    const res = await new ParityClient().get(path(NUTELLA));
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ code: '7612345678900', source: 'openfoodfacts', name: 'Bio Vollmilch', brand: '', generic: 'Milch', amount: '1 l' });
  });
}, { modes: ['demo'] });
