import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { delay, http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import RouteFailureError, { routeFailureReasons } from '@/errors/types/route-failure';

// The application replaces fetch with one the mock server cannot see, so the
// mocked one is taken before the application loads and put back after.
const { default: server } = await import('@/setup.test');
const mockedFetch = globalThis.fetch;
const { default: app } = await import('@/app');
const { default: ofetch } = await import('@/utils/ofetch');
const { classifyFailure, fetchUpstream, reasonHeader, upstreamStatusHeader } = await import('@/utils/route-failure');
// The application's own fetch, for a test against a real listener.
const appFetch = globalThis.fetch;
globalThis.fetch = mockedFetch;

// What a request failed with.
const rejection = async (request: Promise<unknown>) => {
    try {
        await request;
    } catch (error) {
        return error;
    }
};

const learnPage = (body: string) => `<html><head><meta charset="utf-8"></head><body><main>${body}</main></body></html>`;

// Each route Workoho maintains, with a document of its source that holds one
// item whose title has characters outside ASCII.
const routes = [
    {
        path: '/easylife365/changelogs',
        source: 'https://docs.easylife365.cloud/changelogs/feed.json',
        answer: () =>
            HttpResponse.json({
                items: [{ url: 'https://docs.easylife365.cloud/changelogs/2026/11/27/collab/aster', title: 'Größe – Aster', content_html: '<p>Größe</p>', date_modified: '2026-11-27T00:00:00.000Z', tags: ['collab'] }],
            }),
    },
    {
        path: '/flexopus/changelog',
        source: 'https://help.flexopus.com/en/ghost/api/content/posts/',
        answer: () => HttpResponse.json({ posts: [{ id: '1', title: 'Größe – Räume', html: '<p>Größe</p>', url: 'https://help.flexopus.com/en/1/', published_at: '2026-11-27T00:00:00.000Z' }] }),
    },
    {
        path: '/microsoft/message-center',
        source: 'https://raw.githubusercontent.com/merill/mc/main/%40data/messages.json',
        // GitHub serves the file as text/plain.
        answer: () => HttpResponse.text(JSON.stringify([{ Id: 'MC1', Title: 'Größe – update', Source: 'messageCenter', StartDateTime: '2026-11-27T00:00:00Z', Body: { Content: '<p>Größe</p>' } }])),
    },
    {
        path: '/microsoftlearn/entra/whats-new',
        source: 'https://learn.microsoft.com/en-us/entra/fundamentals/whats-new',
        answer: () => HttpResponse.html(learnPage('<h2>November 2026</h2><h3>Größe – preview</h3><p>Text</p>')),
    },
    {
        path: '/microsoftlearn/intune/blog',
        source: 'https://techcommunity.microsoft.com/t5/s/gxcuf89792/rss/board',
        answer: () => HttpResponse.xml('<rss version="2.0"><channel><title>Blog</title><item><title>Größe – post</title><link>https://techcommunity.microsoft.com/1</link><description>Text</description></item></channel></rss>'),
    },
    {
        path: '/microsoftlearn/intune/in-development',
        source: 'https://learn.microsoft.com/en-us/intune/whats-new/in-development',
        answer: () => HttpResponse.html(learnPage('<h2>App management</h2><h3 id="a">Größe – planned</h3><p>Text</p>')),
    },
    {
        path: '/microsoftlearn/intune/whats-new',
        source: 'https://learn.microsoft.com/en-us/intune/whats-new/',
        answer: () => HttpResponse.html(learnPage('<h2>Week of November 23, 2026</h2><h3>App management</h3><h4 id="a">Größe – released</h4><p>Text</p>')),
    },
];

describe('classifyFailure', () => {
    it('names a status the source answered with', async () => {
        server.use(http.get('http://rsshub.test/gone', () => new HttpResponse(null, { status: 404 })));
        const error = await rejection(ofetch('http://rsshub.test/gone', { retry: 0 }));
        expect(classifyFailure(error)).toEqual({ reason: 'upstream-status', upstreamStatus: 404 });
    });

    it('names a source that did not answer in time', async () => {
        server.use(
            http.get('http://rsshub.test/slow', async () => {
                await delay(500);
                return HttpResponse.text('late');
            })
        );
        const error = await rejection(ofetch('http://rsshub.test/slow', { retry: 0, timeout: 50 }));
        expect(classifyFailure(error)).toEqual({ reason: 'upstream-timeout' });
    });

    it('names a source that could not be reached', async () => {
        // A port nothing listens on any more: the mock server lets the request through.
        const listener = createServer();
        await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
        const { port } = listener.address() as AddressInfo;
        await new Promise((resolve) => listener.close(resolve));

        const error = await rejection(ofetch(`http://127.0.0.1:${port}/`, { retry: 0 }));
        expect(classifyFailure(error)).toEqual({ reason: 'upstream-unreachable' });
    });

    it('names a connect that timed out on every address of the source', () => {
        const connect = Object.assign(new AggregateError([Object.assign(new Error('v6'), { code: 'ETIMEDOUT' }), Object.assign(new Error('v4'), { code: 'ECONNREFUSED' })], 'connect failed'), { code: 'ETIMEDOUT' });
        const inner = new AggregateError([Object.assign(new Error('v6'), { code: 'ENETUNREACH' }), Object.assign(new Error('v4'), { code: 'UND_ERR_CONNECT_TIMEOUT' })], 'connect failed');
        const refused = new AggregateError([Object.assign(new Error('v4'), { code: 'ECONNREFUSED' })], 'connect failed');
        const fetchError = (cause: unknown) => Object.assign(new Error('fetch failed', { cause: new TypeError('fetch failed', { cause }) }), { name: 'FetchError' });

        expect(classifyFailure(fetchError(connect))).toEqual({ reason: 'upstream-timeout' });
        expect(classifyFailure(fetchError(inner))).toEqual({ reason: 'upstream-timeout' });
        expect(classifyFailure(fetchError(refused))).toEqual({ reason: 'upstream-unreachable' });
    });

    it('names a document the route cannot read', () => {
        expect(classifyFailure(new RouteFailureError('parse-error', 'changed'))).toEqual({ reason: 'parse-error' });
    });

    it('gives no reason for anything else, a bug in a route included', () => {
        expect(classifyFailure(new Error('this route is empty'))).toBeUndefined();
        expect(classifyFailure(new TypeError('x is undefined'))).toBeUndefined();
        expect(classifyFailure(new SyntaxError('Unexpected token'))).toBeUndefined();
        expect(classifyFailure('text')).toBeUndefined();
        expect(classifyFailure(null)).toBeUndefined();
    });

    it('drops an upstream status that is no HTTP status', () => {
        expect(classifyFailure(new RouteFailureError('upstream-status', 'odd', { upstreamStatus: 700 }))).toEqual({ reason: 'upstream-status' });
    });
});

describe('fetchUpstream', () => {
    it('aborts a source that sends its headers and then stalls the body, on each of its two attempts', async () => {
        // A real listener read with the application's own fetch: the mock server
        // does not tie a body to the request's signal.
        let requests = 0;
        let closed = 0;
        const listener = createServer((request, response) => {
            requests++;
            request.socket.on('close', () => closed++);
            // Headers and a first chunk at once, then nothing.
            response.writeHead(200, { 'Content-Type': 'application/json' });
            response.write('{"items":');
        });
        await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
        const { port } = listener.address() as AddressInfo;

        globalThis.fetch = appFetch;
        try {
            const started = Date.now();
            const error = await rejection(fetchUpstream(`http://127.0.0.1:${port}/`, { responseType: 'json', timeout: 600 }));

            expect(classifyFailure(error)).toEqual({ reason: 'upstream-timeout' });
            expect(requests).toBe(2);
            expect(Date.now() - started).toBeLessThan(5000);
            // The connections are gone, not left to the client's own body timeout.
            await vi.waitFor(() => expect(closed).toBe(2), { timeout: 2000 });
        } finally {
            globalThis.fetch = mockedFetch;
            listener.closeAllConnections();
            await new Promise((resolve) => listener.close(resolve));
        }
    });

    it('does not try again when the source answers with a status that will not change', async () => {
        let requests = 0;
        server.use(
            http.get('http://rsshub.test/forbidden', () => {
                requests++;
                return new HttpResponse('no', { status: 403 });
            })
        );
        const error = await rejection(fetchUpstream('http://rsshub.test/forbidden'));
        expect(classifyFailure(error)).toEqual({ reason: 'upstream-status', upstreamStatus: 403 });
        expect(requests).toBe(1);
    });
});

describe('a route that fails', () => {
    it('answers 503 with the status its source gave', async () => {
        server.use(http.get(routes[5].source, () => new HttpResponse(null, { status: 404 })));
        const response = await app.request(`${routes[5].path}?format=json`);
        expect(response.status).toBe(503);
        expect(response.headers.get(reasonHeader)).toBe('upstream-status');
        expect(response.headers.get(upstreamStatusHeader)).toBe('404');
        // A proxy must not keep serving the failure for the feed's max-age.
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(response.headers.get('content-type')?.toLowerCase()).toContain('charset=utf-8');
    });

    it('answers 503 with a parse error when the page holds no item', async () => {
        server.use(http.get(routes[5].source, () => HttpResponse.html(learnPage('<p>Moved.</p>'))));
        const response = await app.request(routes[5].path);
        expect(response.status).toBe(503);
        expect(response.headers.get(reasonHeader)).toBe('parse-error');
        expect(response.headers.get(upstreamStatusHeader)).toBeNull();
        expect(response.headers.get('content-type')?.toLowerCase()).toContain('charset=utf-8');
    });

    it('answers 503 with a parse error when the source is not the JSON it reads', async () => {
        server.use(http.get(routes[0].source, () => HttpResponse.html('<html>Sign in</html>')));
        const response = await app.request(routes[0].path);
        expect(response.status).toBe(503);
        expect(response.headers.get(reasonHeader)).toBe('parse-error');
    });

    it('names the status, not a parse error, when a JSON source answers with an error page, and tries again first', async () => {
        let requests = 0;
        server.use(
            http.get(routes[0].source, () => {
                requests++;
                return HttpResponse.html('<html>Bad gateway</html>', { status: 502 });
            })
        );
        const response = await app.request(routes[0].path);
        expect(response.status).toBe(503);
        expect(response.headers.get(reasonHeader)).toBe('upstream-status');
        expect(response.headers.get(upstreamStatusHeader)).toBe('502');
        expect(requests).toBe(2);
    });

    it('answers 503 with a parse error when the source is no feed', async () => {
        server.use(http.get(routes[4].source, () => HttpResponse.html('<html>Sign in</html>')));
        const response = await app.request(routes[4].path);
        expect(response.status).toBe(503);
        expect(response.headers.get(reasonHeader)).toBe('parse-error');
    });

    it('names no reason outside the fixed set', async () => {
        const response = await app.request('/test/error');
        expect(response.status).toBe(503);
        expect(response.headers.get(reasonHeader)).toBeNull();
        expect(routeFailureReasons).toEqual(['upstream-timeout', 'upstream-status', 'upstream-unreachable', 'parse-error']);
    });
});

describe('the routes Workoho maintains', () => {
    for (const route of routes) {
        for (const format of ['rss', 'atom', 'json']) {
            it(`${route.path} delivers UTF-8 and says so as ${format}`, async () => {
                server.use(http.get(route.source, route.answer));
                const response = await app.request(`${route.path}?format=${format}`);
                expect(response.status).toBe(200);
                expect(response.headers.get('content-type')?.toLowerCase()).toContain('charset=utf-8');
                expect(response.headers.get(reasonHeader)).toBeNull();

                const text = new TextDecoder('utf-8', { fatal: true }).decode(await response.arrayBuffer());
                expect(text).toContain('Größe –');
                if (format !== 'json') {
                    expect(text).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>/);
                }
            });
        }
    }
});
