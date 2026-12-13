// POST /api/v1/build/claim: the one unsigned transaction that collects the rewards a staked position has earned in its gauge
// (docs/design_agent_api.md, sections 4 and 5). The body holds exactly the two fields below.
import { buildHandler } from '../../../lib/handler.js'
import { claimAnswer } from '../../../lib/earnings_build.js'
import { readAndSimulate } from '../../../lib/rpc.js'

export default buildHandler({
  fields: { address: 'address', positionId: 'uint' },
  answer: async (b) => claimAnswer(b, { readAndSimulate }),
})
