// POST /api/v1/build/tank-withdraw: the one unsigned transaction that withdraws from the caller's own gas tank,
// at most what it holds (docs/design_agent_api.md, section 5, rule 1). Never kept: a kept answer sent twice
// would withdraw twice.
import { buildHandler } from '../../../lib/handler.js'
import { tankWithdrawAnswer } from '../../../lib/tank_build.js'
import { readAndSimulate } from '../../../lib/rpc.js'

export default buildHandler({
  fields: { address: 'address', amountWei: 'uint' },
  keep: false,
  answer: async (b) => tankWithdrawAnswer(b, { readAndSimulate }),
})
