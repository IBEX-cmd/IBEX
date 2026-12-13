// POST /api/v1/build/update-parameters: the one unsigned transaction that writes a position's four settings
// (docs/design_agent_api.md, sections 3 to 5). The body holds exactly the six fields below: all four settings
// must be named, the builder fills nothing in.
import { buildHandler } from '../../../lib/handler.js'
import { updateParametersAnswer } from '../../../lib/settings_build.js'
import { readAndSimulate } from '../../../lib/rpc.js'

export default buildHandler({
  fields: { address: 'address', positionId: 'uint', widthBps: 'uint', delaySeconds: 'uint', autoRebalance: 'bool', autoCompound: 'bool' },
  answer: async (b) => updateParametersAnswer(b, { readAndSimulate }),
})
