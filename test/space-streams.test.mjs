import test from 'node:test';
import assert from 'node:assert/strict';
import { listSpaceStreams, SPACE_STREAMS } from '../services/seo-injector/src/space-streams.mjs';
import { renderPublicRoute } from '../services/seo-injector/src/public-routes.mjs';
import { handleRequest } from '../services/seo-injector/src/handler.mjs';

test('space stream catalog is public, official, and bounded', () => {
  assert.equal(SPACE_STREAMS.length, 2);
  const streams = listSpaceStreams();
  assert.deepEqual(streams.map((stream) => stream.provider), ['NASA', 'NASA']);
  assert.ok(streams.every((stream) => stream.sourceUrl.startsWith('https://')));
  assert.ok(streams.every((stream) => stream.status === 'scheduled-or-live'));
});

test('space live page renders privacy-enhanced embed and NASA source links', async () => {
  const response = renderPublicRoute('/space-live');
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.ok(html.includes('Live views from space'));
  assert.ok(html.includes('https://www.youtube-nocookie.com/embed/live_stream'));
  assert.ok(html.includes('https://plus.nasa.gov/'));
  assert.ok(html.includes('does not proxy, record, or rebroadcast'));
});

test('space stream catalog API response is public, official, and bounded', async () => {
  const response = await handleRequest(new Request('https://www.dunesub.de/api/space/streams'), {}, { makeRewriter: () => ({}) });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, 'ok');
  assert.equal(body.streams.length, 2);
  assert.deepEqual(body.streams.map((stream) => stream.provider), ['NASA', 'NASA']);
  assert.ok(body.streams.every((stream) => stream.sourceUrl.startsWith('https://')));
  assert.ok(body.streams.every((stream) => stream.status === 'scheduled-or-live'));
});

test('space stream API exposes only public catalog metadata', async () => {
  const response = await handleRequest(new Request('https://www.dunesub.de/api/space/streams'), {}, { makeRewriter: () => ({}) });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, 'ok');
  assert.equal(body.streams.length, 2);
  assert.ok(body.streams.every((stream) => typeof stream.sourceUrl === 'string' && stream.sourceUrl.startsWith('https://')));
  assert.ok(!JSON.stringify(body).includes('embedUrl'));
});
