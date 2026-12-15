// POST /api/read/mcp: the MCP server (docs/design_mcp_server.md). READ-ONLY, like everything under /api/read:
// four tools, each the function of a read endpoint or the link builder, and the guide as one fixed text. It
// builds no transaction and imports no builder; mcp.test.mjs holds both. No environment variable is read, no
// cookie, no CORS header. This function is its own instance: it keeps its own answers, by the endpoints' rules.
import { createMcp, UNPARSED } from '../../lib/mcp.js'
import { keptText, keptByAddress, readBody } from '../../lib/handler.js'
import { poolsAnswer } from '../../lib/pools_read.js'
import { positionsAnswer } from '../../lib/positions_read.js'
import { keptDepth } from '../../lib/depth.js'
import { linkAnswer } from '../../lib/link.js'
import { readAt, readStages } from '../../lib/rpc.js'
import { readFile } from '../../lib/blob.js'
import { GUIDE } from '../../lib/guide_text.js'
import { KB } from '../../lib/kb_text.js'

export const MAX_MCP_BODY = 4096
const fresh = (body) => (body.chain.status === 'ok' ? 5_000 : 2_000)
const handle = createMcp({
  guide: GUIDE,
  kb: KB,
  reads: {
    // the same answers, kept by the same rules, as /api/v1/pools, /api/v1/depth and /api/v1/positions
    poolsText: keptText({ answer: () => poolsAnswer({ readAt, readFile }), keepMs: fresh }),
    depthText: keptText({ answer: async () => (await keptDepth({ readStages })).answer, keepMs: () => 1_000 }),
    positionsText: keptByAddress({ answer: (address) => positionsAnswer(address, { readStages, readFile, readDepth: () => keptDepth({ readStages }) }), keepMs: fresh }),
    link: linkAnswer,
  },
})

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cache-Control', 'no-store')
  const headers = {}
  for (const [k, v] of Object.entries(req.headers ?? {})) if (typeof v === 'string') headers[k.toLowerCase()] = v
  let body
  if (req.method === 'POST') { try { body = await readBody(req, MAX_MCP_BODY) } catch { body = UNPARSED } }
  let out
  try { out = await handle({ httpMethod: req.method, headers, body }) }
  catch { out = { status: 500, body: { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'the answer could not be built' } } } }
  if (out.allow) res.setHeader('Allow', out.allow)
  res.statusCode = out.status
  return res.end(out.body === null ? '' : JSON.stringify(out.body))
}
