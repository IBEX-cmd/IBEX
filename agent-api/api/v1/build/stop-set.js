// POST /api/v1/build/stop-set: the one unsigned transaction that sets or changes the panic sell of a band, or the
// stop of a sell order (docs/design_agent_expert.md, section 4). The body holds exactly the four fields below.
import { buildHandler } from '../../../lib/handler.js'
import { stopSetAnswer } from '../../../lib/stop_build.js'
import { readAndSimulate } from '../../../lib/rpc.js'
import { readFile } from '../../../lib/blob.js'

export default buildHandler({
  fields: { address: 'address', positionId: 'uint', stopTick: 'int', slippageBps: 'uint' },
  answer: async (b) => stopSetAnswer(b, { readAndSimulate, readFile }),
})
