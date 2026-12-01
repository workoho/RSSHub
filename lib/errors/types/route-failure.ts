export const routeFailureReasons = ['upstream-timeout', 'upstream-status', 'upstream-unreachable', 'parse-error'] as const;

export type RouteFailureReason = (typeof routeFailureReasons)[number];

/**
 * A route failed for a reason a reader of the feed can act on. The error
 * handler names the reason in the `RSSHub-Error-Reason` response header.
 */
class RouteFailureError extends Error {
    name = 'RouteFailureError';
    reason: RouteFailureReason;
    upstreamStatus?: number;

    constructor(reason: RouteFailureReason, message: string, options?: { cause?: unknown; upstreamStatus?: number }) {
        super(message, { cause: options?.cause });
        this.reason = reason;
        this.upstreamStatus = options?.upstreamStatus;
    }
}

export default RouteFailureError;
