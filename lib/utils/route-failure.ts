import type { RouteFailureReason } from '@/errors/types/route-failure';
import RouteFailureError from '@/errors/types/route-failure';
import ofetch from '@/utils/ofetch';

export const reasonHeader = 'RSSHub-Error-Reason';
export const upstreamStatusHeader = 'RSSHub-Error-Upstream-Status';

// A reader that waits 15 seconds for the feed gets the reason instead of
// its own timeout: two attempts, each with its body, and the pause between
// them stay below that.
const upstreamTimeout = 6000;
const upstreamRetryDelay = 500;
const upstreamRetryStatuses = new Set([408, 425, 429, 500, 502, 503, 504]);

const timeoutNames = new Set(['TimeoutError', 'AbortError', 'HeadersTimeoutError', 'BodyTimeoutError', 'ConnectTimeoutError']);
const timeoutCodes = new Set(['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);
const requestErrorNames = new Set(['FetchError', 'HTTPError', 'RequestError']);

interface Failure {
    reason: RouteFailureReason;
    upstreamStatus?: number;
}

const isStatus = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599;

const timedOut = (error: unknown, depth = 0): boolean => {
    if (!error || typeof error !== 'object' || depth > 5) {
        return false;
    }
    // A connect to a host with several addresses fails as an AggregateError, one error an address.
    const { name, code, cause, errors } = error as { name?: unknown; code?: unknown; cause?: unknown; errors?: unknown };
    return (typeof name === 'string' && timeoutNames.has(name)) || (typeof code === 'string' && timeoutCodes.has(code)) || timedOut(cause, depth + 1) || (Array.isArray(errors) && errors.some((inner) => timedOut(inner, depth + 1)));
};

/**
 * Why a route failed, when the error says so: a request to the source that
 * timed out, was answered with an error status or reached nobody, or a
 * document the route itself refused (`RouteFailureError`). Anything else has
 * no reason: a bug in a route is not the source's fault.
 */
export const classifyFailure = (error: unknown): Failure | undefined => {
    if (!error || typeof error !== 'object') {
        return;
    }
    if (error instanceof RouteFailureError) {
        return { reason: error.reason, upstreamStatus: isStatus(error.upstreamStatus) ? error.upstreamStatus : undefined };
    }

    const { name, statusCode, status, response } = error as { name?: unknown; statusCode?: unknown; status?: unknown; response?: { status?: unknown; statusCode?: unknown } };

    if (typeof name === 'string' && requestErrorNames.has(name)) {
        const upstreamStatus = [statusCode, status, response?.status, response?.statusCode].find((value) => isStatus(value));
        if (upstreamStatus !== undefined) {
            return { reason: 'upstream-status', upstreamStatus };
        }
        return { reason: timedOut(error) ? 'upstream-timeout' : 'upstream-unreachable' };
    }
    if (name === 'TimeoutError') {
        return { reason: 'upstream-timeout' };
    }
};

/**
 * The source's document for a route that names its failures: bounded in time,
 * and a document that is not the expected kind is a parse error, not a crash
 * further down. The document is always read as text, so an error status is
 * seen, and retried, before anything is parsed: a source that serves JSON as
 * text/plain is still parsed, and an error page is never taken for bad JSON.
 */
export const fetchUpstream = async <T = string>(url: string, options: { query?: Record<string, string | number>; responseType?: 'json' | 'text'; timeout?: number } = {}): Promise<T> => {
    const text = await readWithRetry(url, options.query, options.timeout ?? upstreamTimeout);

    if (typeof text !== 'string') {
        throw new RouteFailureError('parse-error', `The source at ${new URL(url).host} did not answer with text.`);
    }
    if (options.responseType !== 'json') {
        return text as T;
    }
    try {
        return JSON.parse(text);
    } catch (error) {
        throw new RouteFailureError('parse-error', `The source at ${new URL(url).host} did not answer with JSON.`, { cause: error });
    }
};

// One attempt, headers and body, within `timeout`. ofetch's own timeout ends
// when the headers arrive, so the signal is ours: it aborts the request
// itself, and a source that stalls its body leaves no connection behind.
async function readOnce(url: string, query: Record<string, string | number> | undefined, timeout: number): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new RouteFailureError('upstream-timeout', `The source at ${new URL(url).host} did not answer within ${timeout / 1000} seconds.`)), timeout);
    try {
        return await ofetch(url, { query, responseType: 'text', signal: controller.signal, retry: 0 });
    } catch (error) {
        // An abort surfaces wrapped or bare, depending on where it hit.
        throw controller.signal.aborted ? controller.signal.reason : error;
    } finally {
        clearTimeout(timer);
    }
}

const retryable = (error: unknown) => {
    const failure = classifyFailure(error);
    return failure !== undefined && failure.reason !== 'parse-error' && (failure.upstreamStatus === undefined || upstreamRetryStatuses.has(failure.upstreamStatus));
};

async function readWithRetry(url: string, query: Record<string, string | number> | undefined, timeout: number): Promise<unknown> {
    try {
        return await readOnce(url, query, timeout);
    } catch (error) {
        if (!retryable(error)) {
            throw error;
        }
    }
    await new Promise((resolve) => setTimeout(resolve, upstreamRetryDelay));
    return readOnce(url, query, timeout);
}

/** Fails the route with a parse error when what it read holds no item. */
export const requireItems = <T>(items: T[], what: string): T[] => {
    if (items.length === 0) {
        throw new RouteFailureError('parse-error', `No ${what} found; the source's page may have changed.`);
    }
    return items;
};
