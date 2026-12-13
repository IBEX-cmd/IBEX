// POST /api/v1/build/staking: the one unsigned transaction that puts a position into its pool's gauge or takes
// it out (docs/design_agent_api.md, sections 4 and 5). The body holds exactly the three fields below.
import { buildHandler } from '../../../lib/handler.js'
import { stakingAnswer } from '../../../lib/settings_build.js'
import { readAndSimulate } from '../../../lib/rpc.js'

export default buildHandler({
  fields: { address: 'address', positionId: 'uint', stake: 'bool' },
  answer: async (b) => stakingAnswer(b, { readAndSimulate }),
})
