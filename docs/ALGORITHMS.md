# In-process quota engine

In local reference mode a gateway owns one limiter per service. All methods and callers share that service budget. Admission occurs after route validation and before upstream work. Even failed upstream calls consume admission. Health probes bypass quotas. State resets at restart. The playground uses this mode. Deployed gateway replicas use Redis for shared decisions.

| Method  | Work                                                              | Storage | Trade-off                                               |
| ------- | ----------------------------------------------------------------- | ------- | ------------------------------------------------------- |
| fixed   | O(1)                                                              | O(1)    | Cheap aligned intervals permit boundary bursts          |
| sliding | O(1) amortized, O(n) on mass expiry                               | O(n)    | Exact rolling log costs one timestamp per accepted call |
| token   | O(1)                                                              | O(1)    | Allows idle credit to fund a burst                      |
| leaky   | Expected constant queue insertion and removal plus runtime timers | O(q)    | Smooth release costs open sockets and delay             |

## Fixed and sliding

For three admissions per 1000 ms, send three at 999 ms and three at 1000 ms. The fixed counter admits all six. The circular timestamp log admits only the first three until 1999 ms. The rolling interval excludes its left boundary. Every timestamp is appended and expired once. Rejections never add timestamps.

## Token

Start full. Each elapsed millisecond earns quota credit units and each request costs windowMs units. With quota 3 and a 1000 ms window an empty bucket needs 334 whole milliseconds for the next request. Fractional credit survives admission. Capacity caps idle accumulation.

## Leaky

The first request can leave immediately. Waiting capacity excludes that dispatch. A FIFO Set removes cancelled callers by identity. One release timer spaces starts by ceil(windowMs / quota) milliseconds, rounding conservatively. Per-ticket timers enforce the earlier queue or route deadline. Late wakeups discard expired heads and release at most one valid request. Processing time can overlap. This controls start rate, not active concurrency.

## HTTP contract

RateLimit-Limit is window quota or bucket capacity. RateLimit-Remaining reports available counter units, whole tokens or free waiting slots after dispatch. Rejections report zero. RateLimit-Reset is a relative whole-second hint rounded up to the next boundary, oldest expiry, next token or queue release. An impossible wait can extend that hint. A 429 includes Retry-After of at least one second. Another caller may take the next slot.

The monotonic clock is anchored to process time origin. State changes occur before yielding to another handler. This relies on one JavaScript event loop. Compose uses the [shared Redis implementation](DISTRIBUTED.md).
