// POST /api/read/link: the link to ibex.farm's own deposit form for one pool, with the band, the delay and the
// amounts typed in (docs/design_agent_links.md, section 5). The answer is a link and nothing else: no
// transaction, no address to send to. It reads nothing, so it is never kept. With the MCP server (mcp.js) it is
// one of the two files under /api/read that are not a read of /api/v1; never add a build endpoint here.
import { buildHandler } from '../../lib/handler.js'
import { linkAnswer } from '../../lib/link.js'

export default buildHandler({
  fields: { poolId: 'poolId', amount0: 'uint', amount1: 'uint', widthBps: 'uint', delaySeconds: 'uint' },
  answer: linkAnswer,
  keep: false,
})
