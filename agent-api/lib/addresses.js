// The agent API's own addresses (docs/design_agent_api.md, section 6): it shares no code and no settings with
// the site. agent-api/crosscheck.mjs, run on the Mac and by the Checker, compares them with web/src/net.ts.
export const CHAIN_ID = 4663
// Both in checksum spelling (EIP-55), as every `to` of a built transaction is: a wallet library that checks it
// refuses an address with one changed character, which all lower case never lets it do (Auditor, 2026-12-15).
// crosscheck.mjs holds these two and every token of the list to cast's own spelling.
export const DIAMOND = '0xB5F57050a16FA7054FDf59b241F34Ac99b713369'
export const GAS_BANK = '0x3fc7de6ae883B43543A7d73896E7EA9bBb0A9341'
export const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11'
// the vault's position adapter of each venue in scope: a pool of the list names one of these two, and no other
export const POSITION_ADAPTERS = {
  up: '0x42e6f1C48e3581998609E368CC4CF2e62c72558f',
  uni: '0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1',
}
// The zap (docs/design_agent_zap_out.md): the one contract besides the vault and the gas bank that a built
// transaction may call, for the sale after a withdrawal and nothing else. Each venue's router and the zap's own
// number for its kind are fixed here; the zap refuses a router that is not on its list.
export const ZAP = '0x36A1B2417a9868A601673aCF2495f6AFCFCedb9f'
export const ZAP_ROUTERS = {
  up: { router: '0xC062b870E813fcA720f1e002c234369Ab3aB9415', kind: 1 },
  uni: { router: '0xCaf681a66D020601342297493863E78C959E5cb2', kind: 2 },
}
// each venue's own position manager (what its position adapter's positionManager() answers): a range's NFT is
// read on the manager of its pool's venue and on no other address
export const POSITION_MANAGERS = {
  up: '0x07F44c47743A2f36414A82b9F558ECFCf0EEdCEf',
  uni: '0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3',
}
// the one reward adapter of every gauged pool (the vault refuses any adapter whose vault() is not itself)
export const REWARD_ADAPTER = '0x7D72f2D745583AC2A22E5227cF2E41c56Da00508'
// Never a pool, a token or an adapter of the built-in list (pools.test.mjs refuses each in npm run build).
// It is a list of what is KNOWN on 2026-12-13, not a proof: an address nobody wrote here still passes the
// build. What proves the list is tools/gen_pools.py --check, the gate before every push of this folder.
export const OUT_OF_SCOPE = [
  // the Uniswap V4 adapters (the retired observed adapter last)
  '0x7f546657Fde42e78D2cCD03BfbA0144852680A0A',
  '0x2b45EeeF68B1c0D78321733d5321384fBe1776F2',
  '0xef4617CC34eDbb74023906fDD285cF9fef34c001',
  '0xaFbAb73f7faDdD5221629Ed89283C6E99b9F06Cb',
  // the facades of IBEX's own V4 pools: PONS/USDG, ETH/USDG, ETH/USDG with a hook, AMC/USDG, and the retired AMC one
  '0x3D5c32bC2181408bdDADE6d4e256f159062363B3',
  '0x87Ec2c1B878c06855b65ED2F012260BEC5D0A06b',
  '0x7E52Aa7F9dFf2D1a17A2baD44C2C162bACc98e30',
  '0xED77258e7D1dcAe705DbEf837dB764dEbE95CC44',
  '0xB16Bb9aC0f6353D5D7b810Ef2E7454EBC22f4802',
  // the community pools listed on that day (two V4 facades and one Uniswap V3 pool)
  '0x566dd82ACf511b8d66d7412906ff7c1577E06af6',
  '0xA5C0cdeeB9A30B668500F54520C756B66328b532',
  '0x9c5C56d50578bb7AF74D42B609abA19366e02003',
  // the admin satellites v8, v7 and v6, the read tank, the price observer and the V4 price reference
  '0xBA69Bec9653abFF0b3b9a458262B9dfc2934dfe3',
  '0x3ef6d78158bbd6f7a2c60c5a16fbbd671430e376',
  '0x0D82A65fB3436Cb9692D777452e102788ffA8c68',
  '0x0EFA7567f6614184BA115631a5E7E577E658349D',
  '0xD3e2963E199f8332F48c4c6CF644bD3DfCCaC774',
  '0x9BcE08EEb1f9dFf339F11D88153644A3D56A516d',
]
