// POST /api/v1/build/harvest: the one unsigned transaction that collects the swap fees a position has earned
// (docs/design_agent_api.md, sections 4 and 5). The body holds exactly the two fields below.
import { buildHandler } from '../../../lib/handler.js'
import { harvestAnswer } from '../../../lib/earnings_build.js'
import { readAndSimulate } from '../../../lib/rpc.js'

export default buildHandler({
  fields: { address: 'address', positionId: 'uint' },
  answer: async (b) => harvestAnswer(b, { readAndSimulate }),
})
