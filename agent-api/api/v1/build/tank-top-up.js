// POST /api/v1/build/tank-top-up: the one unsigned transaction that tops up the caller's own gas tank, with at
// most 0.05 ETH (docs/design_agent_api.md, section 5, rule 1). Never kept: asked again, it reads the chain anew.
import { buildHandler } from '../../../lib/handler.js'
import { tankTopUpAnswer } from '../../../lib/tank_build.js'
import { readAndSimulate } from '../../../lib/rpc.js'

export default buildHandler({
  fields: { address: 'address', amountWei: 'uint' },
  keep: false,
  answer: async (b) => tankTopUpAnswer(b, { readAndSimulate }),
})
