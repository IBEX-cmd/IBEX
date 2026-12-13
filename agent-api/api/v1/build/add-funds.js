// POST /api/v1/build/add-funds: the unsigned transactions that add funds to a position's band as it stands
// (docs/design_agent_api.md, sections 4 and 5). The body holds exactly the four fields below; one amount may be "0".
import { buildHandler } from '../../../lib/handler.js'
import { addFundsAnswer } from '../../../lib/funds_build.js'
import { readAndSimulate } from '../../../lib/rpc.js'

export default buildHandler({
  fields: { address: 'address', positionId: 'uint', amount0: 'uint', amount1: 'uint' },
  answer: async (b) => addFundsAnswer(b, { readAndSimulate }),
})
