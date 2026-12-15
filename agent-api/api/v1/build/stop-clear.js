// POST /api/v1/build/stop-clear: the one unsigned transaction that takes a position's stop off
// (docs/design_agent_expert.md, section 4). The body holds exactly the two fields below.
import { buildHandler } from '../../../lib/handler.js'
import { stopClearAnswer } from '../../../lib/stop_build.js'
import { readAndSimulate } from '../../../lib/rpc.js'

export default buildHandler({
  fields: { address: 'address', positionId: 'uint' },
  answer: async (b) => stopClearAnswer(b, { readAndSimulate }),
})
