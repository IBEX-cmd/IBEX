// POST /api/v1/build/limit-order: the unsigned transactions that place a limit order (docs/design_agent_expert.md,
// section 5). The body holds exactly the eight fields below, and for a sell, both stop fields or neither.
import { buildHandler } from '../../../lib/handler.js'
import { limitOrderAnswer } from '../../../lib/limit_build.js'
import { readAndSimulate } from '../../../lib/rpc.js'

export default buildHandler({
  fields: { address: 'address', poolId: 'poolId', side: 'side', amount: 'uint', widthBps: 'uint', closeOnFill: 'bool', expirySeconds: 'uint', stake: 'bool' },
  together: { stopTick: 'int', stopSlippageBps: 'uint' },
  answer: (b) => limitOrderAnswer(b, { readAndSimulate }),
})
