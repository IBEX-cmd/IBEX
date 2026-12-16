// The agent API's built-in pool list (docs/design_agent_api.md, section 3): the vault's curated up. and
// Uniswap V3 pools, and nothing else. WRITTEN BY agent-api/tools/gen_pools.py from the vault's own records;
// never edited by hand, never read from the chain at run time. A pool is in scope when a commit puts it here.
// No Uniswap V4 pool, no community pool, no observed pool: those wait for a later stage.
export const TOKENS = {
  "0x020bfC650A365f8BB26819deAAbF3E21291018b4": {
    "decimals": 18,
    "symbol": "CASHCAT"
  },
  "0x0339f5459FC690aC85F1782e15782A151b4A9E1b": {
    "decimals": 18,
    "symbol": "WALLET"
  },
  "0x07EBB29a38Fbcb41563817e5E19f2ceC619C90D2": {
    "decimals": 18,
    "symbol": "BUN"
  },
  "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73": {
    "decimals": 18,
    "symbol": "WETH"
  },
  "0x0E0d2C89a5a019FE1cF762e5e33187631DACC21B": {
    "decimals": 18,
    "symbol": "CHUMP"
  },
  "0x117cc2133c37B721F49dE2A7a74833232B3B4C0C": {
    "decimals": 18,
    "symbol": "SPY"
  },
  "0x1D11f0496982706C5e14A514D4E79F2e6BdE4516": {
    "decimals": 18,
    "symbol": "DJT"
  },
  "0x232CDFc415D10b673845D83Dc02ba2eaBe7e30d1": {
    "decimals": 18,
    "symbol": "IF"
  },
  "0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18": {
    "decimals": 18,
    "symbol": "AI"
  },
  "0x2cC0FAC44B8252f6B10208B091aFf2c94B4da77D": {
    "decimals": 18,
    "symbol": "INJOH"
  },
  "0x2e0847E8910a9732eB3fb1bb4b70a580ADAD4FE3": {
    "decimals": 18,
    "symbol": "GOOGL"
  },
  "0x322F0929c4625eD5bAd873c95208D54E1c003b2d": {
    "decimals": 18,
    "symbol": "TSLA"
  },
  "0x385b36Ff682Ab4C76E7c37A66b96aABC466471d5": {
    "decimals": 18,
    "symbol": "POOLS"
  },
  "0x39dBED3a2bd333467115dE45665cC57F813C4571": {
    "decimals": 18,
    "symbol": "PONS"
  },
  "0x45242320DBB855EeA8Fd36804C6487E10E97FCF9": {
    "decimals": 18,
    "symbol": "TENDIES"
  },
  "0x4a0E65A3EcceC6dBe60AE065F2e7bb85Fae35eEa": {
    "decimals": 18,
    "symbol": "SPCX"
  },
  "0x4f11d7603D1B0D0f021Db552D8A6d88d7fa38ecf": {
    "decimals": 18,
    "symbol": "aUSD"
  },
  "0x57C0E45cB534413D1C20A4240955d6bB250BB4F1": {
    "decimals": 18,
    "symbol": "UP"
  },
  "0x5aeD379A72BD2533371d153135c47d5EB61BaBc8": {
    "decimals": 18,
    "symbol": "STRIKE"
  },
  "0x5e81213613b6B86EaB4c6c50d718d34359459786": {
    "decimals": 18,
    "symbol": "TTWO"
  },
  "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168": {
    "decimals": 6,
    "symbol": "USDG"
  },
  "0x6245e67affA44a23077f0Ea7f981a8DC743a0c47": {
    "decimals": 18,
    "symbol": "FRONG"
  },
  "0x6330D8C3178a418788dF01a47479c0ce7CCF450b": {
    "decimals": 18,
    "symbol": "COIN"
  },
  "0x96765066f6a040a21EB027167D2315B707c82633": {
    "decimals": 18,
    "symbol": "RVH"
  },
  "0x980dcf6766FA79f5Cf0c4AAdb3ab477ff15a9619": {
    "decimals": 18,
    "symbol": "IBM"
  },
  "0xAa07A0e9209e16aC99708C3EC70159c6eF3128A3": {
    "decimals": 18,
    "symbol": "ORBIO"
  },
  "0xC9a981FEE1F9DEc688bb123ccDeCc63D0deBFC4e": {
    "decimals": 18,
    "symbol": "GLD"
  },
  "0xCEC185eB182c47d1bA1EFc84e6959e18cd620Be4": {
    "decimals": 8,
    "symbol": "cbBTC"
  },
  "0xCceE82fE024c36fA15E1005edE3E9e4787e23D09": {
    "decimals": 18,
    "symbol": "HIMS"
  },
  "0xD5f1afEA47b1A9eab414D2ee740cF1d6d039E725": {
    "decimals": 18,
    "symbol": "microduck"
  },
  "0xD5f3879160bc7c32ebb4dC785F8a4F505888de68": {
    "decimals": 18,
    "symbol": "QQQ"
  },
  "0xD7321801CAae694090694Ff55A9323139F043B88": {
    "decimals": 18,
    "symbol": "JUGGERNAUT"
  },
  "0xD9dB30BB0D2b8d2eae3826A1372117E058791e18": {
    "decimals": 18,
    "symbol": "MOO"
  },
  "0xE3FA12dA7fa026B21817f16622E8AE48fA785166": {
    "decimals": 18,
    "symbol": "YARD"
  },
  "0xF0C4BF4C582cb3836e98394b1d4e7B7281101bE8": {
    "decimals": 18,
    "symbol": "RBLX"
  },
  "0xa30FA36Db767ad9eD3f7a60fC79526fB4d56D344": {
    "decimals": 18,
    "symbol": "USO"
  },
  "0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9": {
    "decimals": 18,
    "symbol": "AAPL"
  },
  "0xab093dEF657F15dF31b33922A95e047aDd645B29": {
    "decimals": 18,
    "symbol": "SHROOM"
  },
  "0xc2362AfF2A2a4CC1f48cF3Dab2C4e2605eb94BA3": {
    "decimals": 18,
    "symbol": "GME"
  },
  "0xc6911796042b15d7Fa4F6CDe69e245DdCd3d9c31": {
    "decimals": 18,
    "symbol": "VIRTUAL"
  },
  "0xc72F232a6869e6CF34dC06129AfFD07F8a2a246A": {
    "decimals": 18,
    "symbol": "MANCER"
  },
  "0xc72b96e0E48ecd4DC75E1e45396e26300BC39681": {
    "decimals": 18,
    "symbol": "INTC"
  },
  "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC": {
    "decimals": 18,
    "symbol": "NVDA"
  },
  "0xe8ffd7e24187F72afB08d75B1bb13088A989a791": {
    "decimals": 18,
    "symbol": "DELTA"
  },
  "0xe93237C50D904957Cf27E7B1133b510C669c2e74": {
    "decimals": 18,
    "symbol": "MSFT"
  },
  "0xe934e36A439C94017B64a3FecE66AF12099aBF50": {
    "decimals": 18,
    "symbol": "STONKBROKER"
  }
}

// poolId is stored without its 0x (see tools/gen_pools.py); POOLS carries it with the 0x
const LIST = [
  {
    "poolId": "dce03f94469e94648eed91bce874f1027da27547c68df4522868f00a87405744",
    "venue": "up",
    "pool": "0x16679e2ac1A798865eCf1c1639e67693ddB1C220",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "tickSpacing": 10,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "49d4d745c7d4cb9bcaf7fa25e543043e1a723ca874f7ce5cf6dd514decc02b1e",
    "venue": "uni",
    "pool": "0x52e65B17fB6E5BA00Ed806f37Afcd2DaA50271Ca",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "tickSpacing": 1,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 100
  },
  {
    "poolId": "3cbc03f06ce84be2ffca6dc1272dab8afbb03ecc2fa56613374e277319cb1783",
    "venue": "up",
    "pool": "0x4E8649Be40aE67EBbcff99C291B92eE03015917b",
    "token0": "0x020bfC650A365f8BB26819deAAbF3E21291018b4",
    "token1": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "tickSpacing": 200,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "05116b38f0efd3e6287840df9445aa0223645e387606d9a70f20d2c073f579bf",
    "venue": "up",
    "pool": "0xEbc250ae14467403029D4943CA4ad4B53B511f34",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0xE3FA12dA7fa026B21817f16622E8AE48fA785166",
    "tickSpacing": 2000,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "f68f5b39485eec214ae0fc246a183d9f15eb841ca1a0977fcabf5f3a4fa22071",
    "venue": "up",
    "pool": "0x1BD5b5315e5350836bd033eF8C0679E5840E5740",
    "token0": "0xE3FA12dA7fa026B21817f16622E8AE48fA785166",
    "token1": "0xe934e36A439C94017B64a3FecE66AF12099aBF50",
    "tickSpacing": 2000,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "414e0011544e74768f0c40d6114f5a8953068c20fca10c8ce896aa75406752cd",
    "venue": "up",
    "pool": "0x5C4cA790d5944e0D5Eb46456FD1B700bf6040849",
    "token0": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "token1": "0xc2362AfF2A2a4CC1f48cF3Dab2C4e2605eb94BA3",
    "tickSpacing": 2000,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "a1189dcebd227cd2b23512acb49ab5c97f6bf576b53bb315de85ce3313860643",
    "venue": "up",
    "pool": "0x23D641FeCcD207E8794c593e8240444A0674C4Ba",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0x57C0E45cB534413D1C20A4240955d6bB250BB4F1",
    "tickSpacing": 200,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "9535983d469bbc523fc2514dce36f05c504ff2166f03b1b3093e91a984fb3b3f",
    "venue": "up",
    "pool": "0x73eF7245B40392ae8710dFB5398f270b07E20d1D",
    "token0": "0x57C0E45cB534413D1C20A4240955d6bB250BB4F1",
    "token1": "0xe934e36A439C94017B64a3FecE66AF12099aBF50",
    "tickSpacing": 200,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "ec28fdf2f654f9fe3111a97a08bdeb8297f451da2009161caca4e1d403f53566",
    "venue": "up",
    "pool": "0xB11ba9a4d345434c25d625C076f23Ad14abC6B3c",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0xe934e36A439C94017B64a3FecE66AF12099aBF50",
    "tickSpacing": 200,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "c93c49d8dcf13305616879bb0908af638cf7264ebc92e7c1bb1fe5863376b743",
    "venue": "up",
    "pool": "0x25C93DaC3A72E48E67314709f058CCf56C0Cf43a",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0x39dBED3a2bd333467115dE45665cC57F813C4571",
    "tickSpacing": 200,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "f98e11b9e2f8565840a34fa74f4cab6fa68ea562172135e0a52677f7b8558d1d",
    "venue": "up",
    "pool": "0x2F393B60eF0CFAf669af63284e5592DC3a657B73",
    "token0": "0x39dBED3a2bd333467115dE45665cC57F813C4571",
    "token1": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "tickSpacing": 60,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "54eafae2af35f44f7ab6265043861c22ca9ac341a8e0962c74d02bc6154eb8b4",
    "venue": "up",
    "pool": "0xD53a623c17A5853838FA140cE5706eA008565dA8",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0x45242320DBB855EeA8Fd36804C6487E10E97FCF9",
    "tickSpacing": 200,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "ee164f95d8baf9949771afd68ea1b69a3fc32f482661fba6a2d2ea94d440162d",
    "venue": "up",
    "pool": "0x1e49a549e9FbbC09e95f7126dCe2071511868aDe",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18",
    "tickSpacing": 200,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "9030653ec7e84c47377ada3b8cdb8619382594b2ac76f73b25fc403750474f64",
    "venue": "uni",
    "pool": "0xd4EB21209C4D6093f80B5b84f5C45cc093EA14a3",
    "token0": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "token1": "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC",
    "tickSpacing": 10,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 500
  },
  {
    "poolId": "0f219e2f85df401a5ed5a84eb12bbb16e06656b2c1cf00f5fdd19cd9efbbd51f",
    "venue": "uni",
    "pool": "0x02175608F1b5E6b5ed221cCFdC7Be197D111D915",
    "token0": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "token1": "0xa30FA36Db767ad9eD3f7a60fC79526fB4d56D344",
    "tickSpacing": 60,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 3000
  },
  {
    "poolId": "b67e6ff9f7a475367516518ab0e1576ef6b119990d3abdebc7bb015450551085",
    "venue": "uni",
    "pool": "0x69BfaF19C9f377BB306a89aEd9F6B07e2c1a8d9a",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "tickSpacing": 10,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 500
  },
  {
    "poolId": "68c428fbb45d77f745003101f9e505d50288eec246dede22b6fbc0878afc5bb3",
    "venue": "uni",
    "pool": "0xEb07d9587eFD1778dFb9c385Ec43EF6d5F9fE401",
    "token0": "0x4a0E65A3EcceC6dBe60AE065F2e7bb85Fae35eEa",
    "token1": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "tickSpacing": 60,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 3000
  },
  {
    "poolId": "649685534ef3e7fdd7f458a75f4e7148246a5195b5272ea5910d3abf4e6fb426",
    "venue": "uni",
    "pool": "0x783C9bbB765047CFdD2b84b92b2Ca9F11D34b7Ed",
    "token0": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "token1": "0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9",
    "tickSpacing": 60,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 3000
  },
  {
    "poolId": "58fbed2960ab0ba84749ccca5d74cfad224ae213dc3f80e5a2c48ab4e9c0c1c2",
    "venue": "uni",
    "pool": "0xeb60bCD1D920ad6E102690CCFC6fB488899E1510",
    "token0": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "token1": "0xe93237C50D904957Cf27E7B1133b510C669c2e74",
    "tickSpacing": 60,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 3000
  },
  {
    "poolId": "f974084e5e415d8642595760eb541d95d6def4e356ff7a7812af89a480e3be3a",
    "venue": "uni",
    "pool": "0x39A200271525E9641e799127bdAB299DAeF21953",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0x232CDFc415D10b673845D83Dc02ba2eaBe7e30d1",
    "tickSpacing": 200,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 10000
  },
  {
    "poolId": "1ac174ea9ba3a8f6b713db69084a84b314ac93981db192282075c6033d130657",
    "venue": "uni",
    "pool": "0xc4a21f9d6485FC5893DD4A491B320a83DAF4Da1D",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18",
    "tickSpacing": 200,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 10000
  },
  {
    "poolId": "feb0ec1aba023518ff19ad0e66b7e25fa981954e2681a5b233134c0e6443e72e",
    "venue": "uni",
    "pool": "0x588b0785f50063260003B7790C42f1eF74902746",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0xD7321801CAae694090694Ff55A9323139F043B88",
    "tickSpacing": 200,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 10000
  },
  {
    "poolId": "d34fd0c6999b66b245bf52b3e1c8762e4e8c207e8b97330e581573e047ac657b",
    "venue": "uni",
    "pool": "0x18C346687DE02eE8814364148F0825EB7f674D44",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0x385b36Ff682Ab4C76E7c37A66b96aABC466471d5",
    "tickSpacing": 200,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 10000
  },
  {
    "poolId": "e1d3afd309bcacef10558527f03403b917194338ec22c96379306ea960580ac5",
    "venue": "uni",
    "pool": "0xEd50bDeeA8aDC232f159486192a4157281D722ff",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0x39dBED3a2bd333467115dE45665cC57F813C4571",
    "tickSpacing": 60,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 3000
  },
  {
    "poolId": "98f692f175b22c089e549efaddcc38251e11a211bf9820ee194ef32c38521535",
    "venue": "uni",
    "pool": "0xA70fc67C9F69da90B63a0e4C05D229954574E313",
    "token0": "0x020bfC650A365f8BB26819deAAbF3E21291018b4",
    "token1": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "tickSpacing": 200,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 10000
  },
  {
    "poolId": "c2fde21a1ed60e44ac43da19d437e8d00387fd82632e2047b137e2001837d2ed",
    "venue": "uni",
    "pool": "0xA43b424Bc609495AED4BCD88d654934b510B0aD9",
    "token0": "0x117cc2133c37B721F49dE2A7a74833232B3B4C0C",
    "token1": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "tickSpacing": 60,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 3000
  },
  {
    "poolId": "71e435df951f16c1de34e41c85e108edafe7011e7144f35dfc13fcfb5a887871",
    "venue": "uni",
    "pool": "0xf4ACdAEEB7022862A763C9B1B885e11191c889E3",
    "token0": "0x322F0929c4625eD5bAd873c95208D54E1c003b2d",
    "token1": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "tickSpacing": 60,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 3000
  },
  {
    "poolId": "59a9cb264b32716e172d1a8ae8632490d10252fe8fd2c7170aa4b4b28dd4cfa6",
    "venue": "uni",
    "pool": "0x34D0dC122CF9A8Eb296fC5e0D3A233625D7d19b7",
    "token0": "0x2e0847E8910a9732eB3fb1bb4b70a580ADAD4FE3",
    "token1": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "tickSpacing": 10,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 500
  },
  {
    "poolId": "da89bf09963ac4ae18e28527bfcba1011d5b47f873b418272cc8149ac515810d",
    "venue": "uni",
    "pool": "0xD30e44aaE604B42a63f6F9A8109FD0408F35b9fb",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0xCEC185eB182c47d1bA1EFc84e6959e18cd620Be4",
    "tickSpacing": 60,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 3000
  },
  {
    "poolId": "429d2b2f75b277c01a6d88920ec04bf241848909991c6309c96f18a6b3317eba",
    "venue": "uni",
    "pool": "0xfBd1b5e73760B59b65c63Cf8214BFd96EB4f4870",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0x96765066f6a040a21EB027167D2315B707c82633",
    "tickSpacing": 200,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 10000
  },
  {
    "poolId": "9c01d5019ce527e9021426b6f0dea4cdbdac68102b33ad36515caefbbe44e68f",
    "venue": "up",
    "pool": "0x29e3F3d9891cAcF213361Bcbcb7728970D53BaA8",
    "token0": "0x4f11d7603D1B0D0f021Db552D8A6d88d7fa38ecf",
    "token1": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "tickSpacing": 10,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "cc9a06572cfc9444d006cc665db761ac41ced684feb9b33acd17eca21bf24881",
    "venue": "up",
    "pool": "0x97Cf6A6271FF5CabdF3A6698E218a47Fb65a15d7",
    "token0": "0x5aeD379A72BD2533371d153135c47d5EB61BaBc8",
    "token1": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "tickSpacing": 2000,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "20a480a2458f1b4288869fb53d90458b9df79a8e22889c9abe474495a59e7db5",
    "venue": "uni",
    "pool": "0x31a89afd92F9397465649AD03226c52292fc1ae5",
    "token0": "0x1D11f0496982706C5e14A514D4E79F2e6BdE4516",
    "token1": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "tickSpacing": 200,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 10000
  },
  {
    "poolId": "17eae64bdf5895b5b846107265120cc1f27437685e9a258cb7f4d7eb36196cf0",
    "venue": "uni",
    "pool": "0x1BDB8e3A79Cb1a7F228808739311E23098D33d43",
    "token0": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "token1": "0xF0C4BF4C582cb3836e98394b1d4e7B7281101bE8",
    "tickSpacing": 60,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 3000
  },
  {
    "poolId": "992d460db84bb72fd167de0c3b91f719969201a4792492cea4a763706b3d12ba",
    "venue": "up",
    "pool": "0xCA56c414FBd2ecB49Be6AFf2B53cf1694876AE05",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0xCEC185eB182c47d1bA1EFc84e6959e18cd620Be4",
    "tickSpacing": 10,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "46f63af069c4899cf9730adad7676c5db6ea53ef95aec2b667267d2588fb3724",
    "venue": "up",
    "pool": "0x96A075e458Ec5d18D120F2Ea933d269C69272A8D",
    "token0": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "token1": "0xD5f1afEA47b1A9eab414D2ee740cF1d6d039E725",
    "tickSpacing": 60,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "04007c7f35957991576c5d0ad2da1dcb6e30d21b04e868f3a9d1e30352be0f0d",
    "venue": "uni",
    "pool": "0x714442e9A611f8561A7dF108D6d925132937cFb8",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0x0E0d2C89a5a019FE1cF762e5e33187631DACC21B",
    "tickSpacing": 200,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 10000
  },
  {
    "poolId": "440c8c4e53f5cc628c5016084bf620c2b04f72e1ca380bd4b23525e06238feea",
    "venue": "up",
    "pool": "0x038c8887edDD3D107bAD196C10f9A7395Ae269DD",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0xD7321801CAae694090694Ff55A9323139F043B88",
    "tickSpacing": 200,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "fed026523ed862d9a6d0cbe6c7befd1aa00309decbae35944dc4ff6841974729",
    "venue": "up",
    "pool": "0x9334BbCBE77C0883d704f71Db35CCF636639334c",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0x6245e67affA44a23077f0Ea7f981a8DC743a0c47",
    "tickSpacing": 200,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "531f56bc009bd699ce56a87a0d9d09515705499d8358dd9ebeb5954289afda3b",
    "venue": "uni",
    "pool": "0xD60A5d14dB690B7Afad71F76B108071D7175597d",
    "token0": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "token1": "0xD5f3879160bc7c32ebb4dC785F8a4F505888de68",
    "tickSpacing": 10,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 500
  },
  {
    "poolId": "0b5a9e343f866f1b1f5ae7061e0cd3131ed4d9cf3e12c30ea32185178fc794ea",
    "venue": "uni",
    "pool": "0xD9Ab4b7fAe6DC2f7020134Ec744A8F53Ef3E5E24",
    "token0": "0x5e81213613b6B86EaB4c6c50d718d34359459786",
    "token1": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "tickSpacing": 60,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 3000
  },
  {
    "poolId": "82e37f45680130f23a0b6ae73605b21572e992d266b9d0426914c8586f9bc52e",
    "venue": "uni",
    "pool": "0x8cD848ce18b829C5c769AFf27164078bB52e0E97",
    "token0": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "token1": "0x980dcf6766FA79f5Cf0c4AAdb3ab477ff15a9619",
    "tickSpacing": 60,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 3000
  },
  {
    "poolId": "7ac3b149eceea0a7617a9b3e0a0147c85c487e3e4e32d7b026994fe676f0e16b",
    "venue": "up",
    "pool": "0x3319CaF98A5C6C947Cb7e6eC6D45d0a8CA090668",
    "token0": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "token1": "0xe934e36A439C94017B64a3FecE66AF12099aBF50",
    "tickSpacing": 60,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "39f3843796a3e4b2b456cede679269c8a248761ddcadae4c608e55124cceba3d",
    "venue": "up",
    "pool": "0x19D55ABa3E5d2C389B7011c634725136dFDcaE33",
    "token0": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "token1": "0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9",
    "tickSpacing": 60,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "643a543e60d8e6e9aa9fb482102c466b0fd138076c5531bb57e9ba60d5e381d7",
    "venue": "up",
    "pool": "0xc9dc17b3fa4d12022E980B1e8Ed118d29c58F2a8",
    "token0": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "token1": "0xC9a981FEE1F9DEc688bb123ccDeCc63D0deBFC4e",
    "tickSpacing": 10,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "9e646cde4e43c2ff5c305fc1602fe2af74461491d7edb4af73f08ff7c62d336d",
    "venue": "up",
    "pool": "0x4230750b3C69AE6054A3F778d75Adc2e9A27D70f",
    "token0": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "token1": "0xe93237C50D904957Cf27E7B1133b510C669c2e74",
    "tickSpacing": 60,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "6ee91b6a3b00e32c5ee4274c2fdb0025978f0fcea018d4f5288a6719ca0370b2",
    "venue": "up",
    "pool": "0xE279774B0Bf7e23E4f4aaf3c7bbC552BC5A92A28",
    "token0": "0x2e0847E8910a9732eB3fb1bb4b70a580ADAD4FE3",
    "token1": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "tickSpacing": 60,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "dd1649bda66fa2bdfb2a76d8a156cf305c78b7f6a8bd8d38008c4bd51364f2fc",
    "venue": "up",
    "pool": "0x9d590437ABaAe12cf9fE0627cAF4CFd633152599",
    "token0": "0x4a0E65A3EcceC6dBe60AE065F2e7bb85Fae35eEa",
    "token1": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "tickSpacing": 10,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "cb59044af0f9a867c4f1d530877ca8aca90ab0528448f43af6beb3d2a48b2723",
    "venue": "up",
    "pool": "0x77BF6D7D6F18C2c0cA0673f95af96a8812a3cb86",
    "token0": "0x322F0929c4625eD5bAd873c95208D54E1c003b2d",
    "token1": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "tickSpacing": 60,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "743d1108b90c741afe3838b4eab5ad59230b5db802df9e5c8bbcfbe4eccf358a",
    "venue": "up",
    "pool": "0x5aD1A528CD9DE3962CB6C75fF250e434887479C1",
    "token0": "0x117cc2133c37B721F49dE2A7a74833232B3B4C0C",
    "token1": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "tickSpacing": 60,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "a4a63308b9b80df6b2b3fffb77e0a03cab321f240dd7a7348950f060b7d16d80",
    "venue": "up",
    "pool": "0xF13a2d87E13904E0B38270686D5953A7D8207b91",
    "token0": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "token1": "0x6330D8C3178a418788dF01a47479c0ce7CCF450b",
    "tickSpacing": 60,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "ff63079599d5c356cbddd28776eee562e212874f713abc6f16dbb8e64d6714d1",
    "venue": "up",
    "pool": "0x18A5aF4E442F8be68968Cc1f00D537F8af2D12Cd",
    "token0": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "token1": "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC",
    "tickSpacing": 60,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "f03c60cb5f597b1d3fb9bd734a0b214a65166ae57e763ceb07a8d8942b285a61",
    "venue": "up",
    "pool": "0x6290Be6e6913708866E6f17eaf3F4FCC7d3fdF67",
    "token0": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "token1": "0xc72b96e0E48ecd4DC75E1e45396e26300BC39681",
    "tickSpacing": 60,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "b2e55bf0a67e8af5231d3afdd7690961b92bcb01caf7f2469e9a7629e52ec848",
    "venue": "uni",
    "pool": "0xC8C90d3a1c1a24967E773ac2aD0d456BA3E31F64",
    "token0": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "token1": "0xCceE82fE024c36fA15E1005edE3E9e4787e23D09",
    "tickSpacing": 60,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 3000
  },
  {
    "poolId": "2051e738a1cd3bea8b5793843489ed1f2ec97f733453c4c414d1a6a0e695f160",
    "venue": "uni",
    "pool": "0x7A6A053eCCf1446A2633E05aA6D40D09381997ec",
    "token0": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "token1": "0xC9a981FEE1F9DEc688bb123ccDeCc63D0deBFC4e",
    "tickSpacing": 60,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 3000
  },
  {
    "poolId": "fd21188fd2d88b29040ed334723aef41c7fae8d1faedf6e59086487e45869878",
    "venue": "uni",
    "pool": "0xD64FbdA67E1015dF43Fa5e49F02cA844729E5F94",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0xe8ffd7e24187F72afB08d75B1bb13088A989a791",
    "tickSpacing": 200,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 10000
  },
  {
    "poolId": "a0d3cf9fef08e3a66baefefc2d55a14d27153dec7c40df07ab3d662d79e40f08",
    "venue": "up",
    "pool": "0x98EE4aA349D837961abEde0Ed2aA121F161668b6",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0xe8ffd7e24187F72afB08d75B1bb13088A989a791",
    "tickSpacing": 200,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "7d3a48d2aa018155ffe7dec162d6cf691b4f6b98ccbe17ac7b40fb9666017e2f",
    "venue": "uni",
    "pool": "0x7a11bC7f32AEA2f81E83DA399C70315d9662869C",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0xc6911796042b15d7Fa4F6CDe69e245DdCd3d9c31",
    "tickSpacing": 60,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 3000
  },
  {
    "poolId": "a53fa350322abd453864ddec7c2819c729f872e056e00b4e862df37b28829c77",
    "venue": "up",
    "pool": "0x8C6A1726427e088575D39d6f0e2Ff6bD892b3FEa",
    "token0": "0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18",
    "token1": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "tickSpacing": 10,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "507618bf64541c3cff1d3a5b615779bf607598100b4aaf9b0cb9fa2178e7d83f",
    "venue": "uni",
    "pool": "0x75Ee717303F5212CC1bE3C52ea21f7128954902e",
    "token0": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "token1": "0xAa07A0e9209e16aC99708C3EC70159c6eF3128A3",
    "tickSpacing": 200,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 10000
  },
  {
    "poolId": "5db721c8d4bb3adb6a94dc7bf527380cbede0b783ee0320c4c022460d91651d9",
    "venue": "up",
    "pool": "0xcF357BA92Ad61D4F3A9E865D859C8492344B6266",
    "token0": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "token1": "0xAa07A0e9209e16aC99708C3EC70159c6eF3128A3",
    "tickSpacing": 100,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "b1be3cb68a02acf77d9acf3b97bda747f2e4ffd8d270029d115b50caa1525475",
    "venue": "uni",
    "pool": "0x9501A20Bedb8beA0798FE5D4c411f5e270965D49",
    "token0": "0x0339f5459FC690aC85F1782e15782A151b4A9E1b",
    "token1": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "tickSpacing": 200,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 10000
  },
  {
    "poolId": "1b7826280dcffbd175e3a9dbb1ae1f708971cb1d9c2cf4c09c51707ba34b3bba",
    "venue": "up",
    "pool": "0x4371Bdecf8Fb7d6679E49dfA0BaaA1F27437D8c3",
    "token0": "0x0339f5459FC690aC85F1782e15782A151b4A9E1b",
    "token1": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "tickSpacing": 200,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "8a94772e6b89606892de13d8aaf868edeb3479f2ffd7c84af20eaa16e4be80d9",
    "venue": "uni",
    "pool": "0x4F22b1A543711903604d5E84333A9FdD4A63166d",
    "token0": "0x07EBB29a38Fbcb41563817e5E19f2ceC619C90D2",
    "token1": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "tickSpacing": 200,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 10000
  },
  {
    "poolId": "e8fa9582f2e4b56596d6147e8008e95cbd31c87b1532a568cefeb316998b6fb3",
    "venue": "up",
    "pool": "0x38951689db00942D82f85d04F70988bfbB5f67D8",
    "token0": "0x07EBB29a38Fbcb41563817e5E19f2ceC619C90D2",
    "token1": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "tickSpacing": 200,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "f78f34d247b464d178ec152de50785a464463181929ed493c7ac52b574104ee9",
    "venue": "up",
    "pool": "0x57dDE9d1677603aC5729D4753B8d64D79c7C8446",
    "token0": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "token1": "0xab093dEF657F15dF31b33922A95e047aDd645B29",
    "tickSpacing": 100,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "e29b7bfd6f55d4f35b4f5688f5def9915a9cf71541a827ce28fc444a145c4e79",
    "venue": "uni",
    "pool": "0xC641a0DC848E7aadd7c69d800BAE2FEA9b258610",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0xab093dEF657F15dF31b33922A95e047aDd645B29",
    "tickSpacing": 200,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 10000
  },
  {
    "poolId": "7dfdab57625a75aff7daeb65cb0dcbed476405b9233bd07ff782c3c70f824850",
    "venue": "up",
    "pool": "0xE39a15C1F044Cf44cE8c32a15385A2828F3D90BE",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0xc72F232a6869e6CF34dC06129AfFD07F8a2a246A",
    "tickSpacing": 200,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "f4c3361b8081c3dff1adfdc4c34d966edaf155d3f6faff3d2f34f6998e4a0eaf",
    "venue": "uni",
    "pool": "0x543127d6a1932689fAaCc1Afad4A81146d9ccF54",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0xc72F232a6869e6CF34dC06129AfFD07F8a2a246A",
    "tickSpacing": 200,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 10000
  },
  {
    "poolId": "a26009a3245e219a1c19e5a1bc21b998aad1d723e826874a30080ae295040921",
    "venue": "up",
    "pool": "0x88e97c5b9c8B1183F60D7Ce7fCA5BAb7392fa445",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0xD9dB30BB0D2b8d2eae3826A1372117E058791e18",
    "tickSpacing": 200,
    "positionAdapter": "0x42e6f1C48e3581998609E368CC4CF2e62c72558f",
    "rewardAdapter": "0x7D72f2D745583AC2A22E5227cF2E41c56Da00508",
    "uniFee": null
  },
  {
    "poolId": "5dca63ff679f3336f42eecf6097bb5f02618367f2020fa269bda1ecc6169f1fc",
    "venue": "uni",
    "pool": "0x9036A9406DAC1c252C364D037f489E5F0A752F54",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0xD9dB30BB0D2b8d2eae3826A1372117E058791e18",
    "tickSpacing": 200,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 10000
  },
  {
    "poolId": "b117b60eba3a7363d24c7fc141e9e4dae8eb91c987e8346948e9408eafa08e4c",
    "venue": "uni",
    "pool": "0xB09fa4f04032b9d9e690ac4a1d29523b5f9A72DC",
    "token0": "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    "token1": "0x2cC0FAC44B8252f6B10208B091aFf2c94B4da77D",
    "tickSpacing": 200,
    "positionAdapter": "0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1",
    "rewardAdapter": null,
    "uniFee": 10000
  }
]

export const POOLS = LIST.map((p) => ({ ...p, poolId: '0x' + p.poolId }))
