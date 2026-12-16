// POST /api/v1/build/shape: the unsigned transactions that open a curve or a bid-ask (docs/design_agent_expert.md,
// section 5). The body holds exactly the nine fields below, and `shells` for a curve only.
import { buildHandler } from '../../../lib/handler.js'
import { shapeAnswer } from '../../../lib/shape_build.js'
import { readAndSimulate } from '../../../lib/rpc.js'

export default buildHandler({
  fields: { address: 'address', poolId: 'poolId', shape: 'shape', amount0: 'uint', amount1: 'uint', widthBps: 'uint', delaySeconds: 'uint', autoRebalance: 'bool', stake: 'bool' },
  together: { shells: 'uint' },
  answer: (b) => shapeAnswer(b, { readAndSimulate }),
})
