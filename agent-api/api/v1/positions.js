// POST /api/v1/positions with {"address": "0x…"} (docs/design_agent_api.md, section 3, "Read"): one wallet's
// open positions as the vault holds them, its gas tank, and the box's money rows. No environment variable is read.
import { addressHandler } from '../../lib/handler.js'
import { positionsAnswer } from '../../lib/positions_read.js'
import { readStages } from '../../lib/rpc.js'
import { readFile } from '../../lib/blob.js'
import { keptDepth } from '../../lib/depth.js'

// kept per address as the pools answer is kept: five seconds when the chain was read, two when it was not
export default addressHandler({
  answer: (address) => positionsAnswer(address, { readStages, readFile, readDepth: () => keptDepth({ readStages }) }),
  keepMs: (body) => (body.chain.status === 'ok' ? 5_000 : 2_000),
})
