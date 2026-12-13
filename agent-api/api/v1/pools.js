// GET /api/v1/pools (docs/design_agent_api.md, section 3, "Read"): the built-in pools, what the chain says of
// each at one block, and the box's band recommendation. No environment variable is read.
import { getHandler } from '../../lib/handler.js'
import { poolsAnswer } from '../../lib/pools_read.js'
import { readAt } from '../../lib/rpc.js'
import { readFile } from '../../lib/blob.js'

// One answer serves every caller of this instance for five seconds, so a burst of requests is not a burst of
// RPC calls. Vercel may run several instances, each reading once in that time: the project's per-IP rate limit
// is what bounds a flood. An answer whose chain read failed is kept two seconds: the RPCs that refused are not
// asked again by every caller, and a caller is told "unread" at most two seconds longer than is true.
export default getHandler({
  answer: () => poolsAnswer({ readAt, readFile }),
  keepMs: (body) => (body.chain.status === 'ok' ? 5_000 : 2_000),
})
