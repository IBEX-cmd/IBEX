/** The Video Academy's lessons: one entry a video in web/public/academy (<id>.mp4, <id>.jpg). The steps are each
 *  video's own captions, word for word, so the page can be read and searched without playing anything. */
export type Lesson = { id: string; group: 'start' | 'easy' | 'expert' | 'more'; title: string; outcome: string; seconds: number;
  docs: string; checked: string; steps: [string, string, string][] }

export const LESSONS = [
  {
    "id": "s01",
    "group": "start",
    "title": "Connect your wallet",
    "outcome": "Get from the IBEX homepage to a connected wallet.",
    "seconds": 49,
    "docs": "start",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Connect your wallet",
        "Get your wallet ready for IBEX on Robinhood Chain."
      ],
      [
        "00:04",
        "Open the official website",
        "Go to ibex.farm and choose Launch App."
      ],
      [
        "00:11",
        "Open your dashboard",
        "From the pools page, select My dashboard."
      ],
      [
        "00:17",
        "Open the wallet connection",
        "Select Connect if a browser wallet is installed; otherwise, look for Connect wallet."
      ],
      [
        "00:23",
        "Choose your connection method",
        "Use a browser wallet such as Rabby or MetaMask, or WalletConnect on desktop or mobile."
      ],
      [
        "00:31",
        "Check the site, chain and account",
        "Check ibex.farm, Robinhood Chain (4663), and your own wallet account before connecting."
      ],
      [
        "00:39",
        "Connected vs read-only",
        "You can also enter a public address just to watch. Connection alone does not deposit funds."
      ],
      [
        "00:45",
        "You are ready to start",
        "Next: fund your keeper gas tank."
      ]
    ]
  },
  {
    "id": "s02",
    "group": "start",
    "title": "Fund the keeper gas tank",
    "outcome": "Prepare the ETH balance that pays for automated keeping.",
    "seconds": 51,
    "docs": "gas",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Fund the keeper gas tank",
        "The keeper needs a gas balance to act on your behalf."
      ],
      [
        "00:04",
        "Two separate ETH balances",
        "Your wallet pays for your own transactions. The keeper uses a separate gas tank."
      ],
      [
        "00:12",
        "How much gas should you add?",
        "The guide illustrates 0.002 ETH for a band and 0.01 ETH for an expert shape. Actual costs vary."
      ],
      [
        "00:20",
        "Fund the gas tank",
        "After connecting, find your gas tank, choose the funding action and enter the amount."
      ],
      [
        "00:30",
        "Review and verify funding",
        "Review and confirm the funding transaction in your wallet. Then check your updated balance."
      ],
      [
        "00:39",
        "Know what the tank pays for",
        "The keeper meters gas per action. Unused ETH is yours to withdraw. Some V4 pools need a separate read tank."
      ],
      [
        "00:47",
        "Keeper balance funded",
        "Next: check and top up the tank."
      ]
    ]
  },
  {
    "id": "s03",
    "group": "start",
    "title": "Top up and manage keeper gas",
    "outcome": "Check your keeper balance and keep track of gas usage.",
    "seconds": 43,
    "docs": "gas",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Top up and manage keeper gas",
        "Check your keeper balance regularly."
      ],
      [
        "00:04",
        "Check your available balance",
        "On your dashboard, check your gas tank balance and state. Pool pages show an estimated gas cost."
      ],
      [
        "00:12",
        "What happens when gas runs low?",
        "Below its required floor, the keeper pauses. Your position is not liquidated; automation simply waits."
      ],
      [
        "00:21",
        "Top up your existing tank",
        "Open the gas funding action, enter the top-up amount, review it in your wallet and confirm yourself."
      ],
      [
        "00:31",
        "Unused gas is withdrawable",
        "Unused gas can be withdrawn separately from liquidity. Taking too much out may pause keeping."
      ],
      [
        "00:39",
        "Gas management complete",
        "Next: find and compare a pool."
      ]
    ]
  },
  {
    "id": "s04",
    "group": "start",
    "title": "Find and compare a pool",
    "outcome": "Understand the key pool metrics before opening a position.",
    "seconds": 73,
    "docs": "pools",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Find and compare a pool",
        "Explore the IBEX pool list and its historical metrics."
      ],
      [
        "00:04",
        "Search for your pair",
        "Launch App, use the exchange tabs or search for your chosen token pair."
      ],
      [
        "00:12",
        "Compare exchanges and income lanes",
        "Check the venue. Gauged up. positions may earn UP emissions; Uniswap V3 and V4 earn swap fees."
      ],
      [
        "00:20",
        "Check community pool status",
        "Community pools are user-listed, not vetted. Verify token and pool addresses before depositing."
      ],
      [
        "00:27",
        "Understand capacity",
        "Capacity estimates how much can be added before your own size starts to dilute the modeled return."
      ],
      [
        "00:35",
        "Read APR as income, not profit",
        "APR is annualised historical income before impermanent loss and gas. It is not a forecast."
      ],
      [
        "00:43",
        "Understand daily return",
        "Daily return compares historical performance with holding, before keeper gas and IBEX entry and exit fees."
      ],
      [
        "00:52",
        "Check the band and time in range",
        "Range time and band width describe the historical profile. Higher APR alone does not mean better results."
      ],
      [
        "01:00",
        "Open a pool to see more",
        "Select the pool to inspect its chart, available bands and gas estimate. Try the historical simulator."
      ],
      [
        "01:09",
        "You can now compare pools",
        "Next: pick a band and liquidity profile."
      ]
    ]
  },
  {
    "id": "e01",
    "group": "easy",
    "title": "Pick a band and profile",
    "outcome": "Understand the trade-off between range width, time in range and income.",
    "seconds": 54,
    "docs": "bands",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Pick a band and profile",
        "Open your chosen pool and compare the available profiles."
      ],
      [
        "00:04",
        "Find available band profiles",
        "Each profile shows a width, delay, historical activity and estimated gas. Values vary by pool."
      ],
      [
        "00:12",
        "What band width changes",
        "Narrower bands concentrate liquidity but can leave range sooner. Wider bands cover larger price moves."
      ],
      [
        "00:21",
        "Three profile rules",
        "Conservative waits one hour, balanced 15 minutes, aggressive 5 minutes. Widths depend on the pool."
      ],
      [
        "00:32",
        "Compare the actual profile numbers",
        "Read time in range, moves per day, income and estimated gas together, not just the APR."
      ],
      [
        "00:42",
        "Not every pool has three profiles",
        "Profiles are based on recorded behavior; if a profile fails its rule, it may not be offered."
      ],
      [
        "00:50",
        "Choose your profile",
        "Next: delay and automatic repositioning."
      ]
    ]
  },
  {
    "id": "e02",
    "group": "easy",
    "title": "Delay and automation",
    "outcome": "Know what the keeper does when price leaves your band.",
    "seconds": 68,
    "docs": "keeping",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Delay and automation",
        "The profile’s delay tells the keeper how long to wait outside your band."
      ],
      [
        "00:04",
        "Price inside the band",
        "While price trades within the range, your liquidity can earn the applicable pool income."
      ],
      [
        "00:11",
        "Price moves outside the band",
        "Out of range, your position can become one-sided and may stop earning."
      ],
      [
        "00:19",
        "Wait for the configured delay",
        "Price must remain outside the band for the delay. The keeper uses time-weighted price checks."
      ],
      [
        "00:28",
        "The keeper moves the range",
        "An ordinary keeper move re-mints the same inventory beside price, without a balancing swap."
      ],
      [
        "00:37",
        "Auto-rebalance or manual",
        "Enable auto-rebalance for eligible keeper moves; manual positions stay where you placed them."
      ],
      [
        "00:45",
        "Gas, price checks and activity limits",
        "Keeper actions depend on gas, price checks and activity caps. Automation is not guaranteed."
      ],
      [
        "00:55",
        "Change settings on a position",
        "Edit band settings from the card. Saved width applies at the next re-mint unless you apply it now."
      ],
      [
        "01:04",
        "Understand the keeper",
        "Next: opening your first two-token band."
      ]
    ]
  },
  {
    "id": "e03",
    "group": "easy",
    "title": "Deposit with two tokens",
    "outcome": "Open an ordinary centered liquidity band using both assets.",
    "seconds": 78,
    "docs": "deposit",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Deposit with two tokens",
        "Connect your wallet, fund keeper gas if needed, and select your pool."
      ],
      [
        "00:04",
        "Choose your band",
        "Pick an available profile for the desired pool, or review the selected band."
      ],
      [
        "00:11",
        "Both assets in one centered band",
        "A normal centered band uses both tokens. Anything the position cannot use is returned."
      ],
      [
        "00:19",
        "Enter both token amounts",
        "Stay in Easy Mode and enter both amounts. Check the ratio and inspect the usable amounts."
      ],
      [
        "00:30",
        "Native ETH for a WETH pool",
        "If you use Pay with ETH, needed ETH can be wrapped to WETH first, with an extra prompt."
      ],
      [
        "00:38",
        "Review the deposit settings",
        "Check the pool, band, delay, income lane, automation, optional stop and your gas balance."
      ],
      [
        "00:48",
        "Review the costs",
        "IBEX charges 1% in and 1% out on applicable principal, no performance fee. Gas and relevant swaps are extra."
      ],
      [
        "00:56",
        "Review and confirm in your wallet",
        "Token approvals and deposits are separate. Review each prompt yourself and wait for confirmation."
      ],
      [
        "01:06",
        "Verify the resulting position",
        "Open your dashboard to check the band, holdings, configuration and position status."
      ],
      [
        "01:14",
        "Two-token deposit workflow",
        "Next: Balance & deposit with one token."
      ]
    ]
  },
  {
    "id": "e04",
    "group": "easy",
    "title": "Balance & deposit",
    "outcome": "Use one token to prepare a normal two-sided deposit.",
    "seconds": 64,
    "docs": "deposit",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Balance & deposit",
        "Only holding one side? IBEX offers two distinct entry methods."
      ],
      [
        "00:04",
        "Enter one token only",
        "Enter an amount on one side and leave the other empty. Choose Balance & deposit for a centered band."
      ],
      [
        "00:13",
        "What the balancing swap does",
        "A zap swaps the required slice into the other asset, returns both to your wallet, then deposits normally."
      ],
      [
        "00:24",
        "Check swap route and minimum output",
        "Review the displayed route and minimum output. V4 may use another eligible venue if its own route fails checks."
      ],
      [
        "00:34",
        "Understand the additional costs",
        "This is a swap, unlike an ordinary keeper move. Trading costs, slippage, gas and deposit/exit fees apply."
      ],
      [
        "00:43",
        "Review the wallet prompts",
        "Review the swap, any approvals or wrapping, then the deposit. Sign and confirm each action yourself."
      ],
      [
        "00:53",
        "Confirm the result",
        "After confirmation, inspect the centered band and remaining wallet balances."
      ],
      [
        "01:00",
        "Balance & deposit workflow",
        "Next: one-sided deposit without balancing."
      ]
    ]
  },
  {
    "id": "e05",
    "group": "easy",
    "title": "Deposit one-sided",
    "outcome": "Place an adjacent single-token range without a balancing swap.",
    "seconds": 72,
    "docs": "deposit",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Deposit one-sided",
        "Use one asset to place a range entirely above or below the market."
      ],
      [
        "00:04",
        "Choose Deposit one-sided",
        "On the deposit screen, enter the token you want to spend, leave the other empty and choose Deposit one-sided."
      ],
      [
        "00:14",
        "Bring quote token: range below price",
        "For a WETH / USDG example, USDG places a buy range below the current price."
      ],
      [
        "00:23",
        "Bring base token: range above price",
        "Bringing WETH places a sell range above price. Confirm the direction shown by the app."
      ],
      [
        "00:32",
        "Wait for price to reach the range",
        "Price must enter the range for trades to convert the inventory. There is no swap-fee income while it waits outside."
      ],
      [
        "00:42",
        "Managing one-sided liquidity",
        "Auto-rebalance is kept off. A fill can reverse if price returns before you close the position."
      ],
      [
        "00:52",
        "Review normal fees and gas",
        "One-sided deposits still pay applicable 1% entry and 1% exit fees, plus gas. No performance fee."
      ],
      [
        "01:00",
        "Review your wallet and position",
        "Review the range and own wallet confirmation. Then inspect the band and single-token inventory."
      ],
      [
        "01:08",
        "One-sided deposit workflow",
        "Next: income and compounding."
      ]
    ]
  },
  {
    "id": "e06",
    "group": "easy",
    "title": "Income and compounding",
    "outcome": "Understand fees, UP emissions and the compounding choice.",
    "seconds": 55,
    "docs": "compound",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Income and compounding",
        "Know where your position’s income comes from before you deposit."
      ],
      [
        "00:04",
        "Fees and UP emissions are different",
        "Staked gauged up. positions earn UP emissions instead of swap fees. Uniswap V3 and V4 earn trading fees."
      ],
      [
        "00:14",
        "Select the income lane",
        "Where offered, compare the two income lanes on the deposit form. A staked position does not earn both."
      ],
      [
        "00:23",
        "Choose auto-compound",
        "For eligible plain bands, auto-compound reinvests eligible trading fees at a move. UP is paid out either way."
      ],
      [
        "00:33",
        "Switch the lane on a live position",
        "On eligible gauged pools, choosing fees unstakes, and changing back to emissions stakes again."
      ],
      [
        "00:42",
        "Income is not overall profit",
        "Review the position’s result versus holding as well as income. Keeper gas and entry and exit fees matter."
      ],
      [
        "00:51",
        "Understand your income settings",
        "Next: setting up Panic Sell."
      ]
    ]
  },
  {
    "id": "e07",
    "group": "easy",
    "title": "Panic Sell, including eligible V4 pools",
    "outcome": "Set, review and manage your optional exit trigger.",
    "seconds": 83,
    "docs": "shapes",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Panic Sell — including eligible V4 pools",
        "Set an optional automatic exit trigger on an eligible plain band."
      ],
      [
        "00:04",
        "What Panic Sell is designed to do",
        "Below a band, you can be holding the falling asset. A stop requests an exit into the quote token if conditions pass."
      ],
      [
        "00:12",
        "Set Panic Sell in Easy Mode",
        "Tick Panic sell if the price falls. Set a percentage below the lower edge and check the calculated trigger."
      ],
      [
        "00:22",
        "Understand the trigger calculation",
        "If the lower edge is $100 and the distance is 10%, the hypothetical trigger is $90."
      ],
      [
        "00:31",
        "Price checks come first",
        "Both live price and the five-minute average must reach the trigger, with gas and a viable swap."
      ],
      [
        "00:40",
        "Updated Uniswap V4 support",
        "Eligible V4 pools also check IBEX reference-market prices. Own-price V4 pools cannot carry a stop."
      ],
      [
        "00:52",
        "Set the slippage allowance",
        "Default 3%, editable from 0.1% to 10%. A sale may wait if it cannot meet the allowance or price checks."
      ],
      [
        "01:02",
        "Set, edit or remove a stop later",
        "Use Set panic sell on your eligible position card, or edit/removal controls. Review your own wallet prompts."
      ],
      [
        "01:11",
        "Know the costs and limitations",
        "Panic Sell costs applicable swap fees, slippage, keeper gas and a 1% exit fee on sale proceeds. Execution is not guaranteed."
      ],
      [
        "01:19",
        "Panic Sell setup workflow",
        "Next: reading your dashboard and position card."
      ]
    ]
  },
  {
    "id": "e08",
    "group": "easy",
    "title": "Read your dashboard and position",
    "outcome": "Understand the band, holdings, earnings and your result against holding.",
    "seconds": 83,
    "docs": "guide",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Read your dashboard and position",
        "Open your dashboard to inspect your positions."
      ],
      [
        "00:04",
        "Open My dashboard",
        "Connect your wallet, or paste an address for read-only inspection."
      ],
      [
        "00:12",
        "Read the position badges",
        "Auto-rebalance and auto-compound are independent settings. Manual means the band stays where placed."
      ],
      [
        "00:20",
        "Check whether price is in range",
        "In range, liquidity can earn. Out of range, it may wait or be due a keeper move."
      ],
      [
        "00:28",
        "Open the pool Chart",
        "The chart shows price candles, your shaded band and the current pool price."
      ],
      [
        "00:36",
        "Watch your token mix change",
        "As price falls inside a band, it buys the falling asset. This documented example shows the inventory shifting."
      ],
      [
        "00:46",
        "Read the earned figure",
        "Earned means collected income, booked in steps at collection events, not continuously."
      ],
      [
        "00:54",
        "Compare PnL versus holding",
        "PnL compares the LP with simply holding the starting assets. Positive value growth can still lag holding."
      ],
      [
        "01:04",
        "Open My positions",
        "Use My positions to find the full history of the address, including closed positions."
      ],
      [
        "01:12",
        "Review the complete record",
        "Check deposits, proceeds, gas and results, with totals and CSV download."
      ],
      [
        "01:19",
        "Read before you act",
        "Next: editing your position settings."
      ]
    ]
  },
  {
    "id": "e09",
    "group": "easy",
    "title": "Edit settings and rebalance",
    "outcome": "Change live-band settings and understand an immediate manual move.",
    "seconds": 72,
    "docs": "keeping",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Edit settings and rebalance",
        "Change settings on a live band without closing the position."
      ],
      [
        "00:04",
        "Open Edit band",
        "Find the live position and choose Edit band."
      ],
      [
        "00:12",
        "Review available settings",
        "Review width, delay, auto-rebalance and auto-compound. All four can be changed in Easy mode."
      ],
      [
        "00:22",
        "Two independent auto flags",
        "Manual leaves the range where placed. Auto-compound controls eligible fee reinvestment."
      ],
      [
        "00:31",
        "Save or apply now",
        "Saving width applies at the next re-mint. If offered, Save and apply now re-mints immediately."
      ],
      [
        "00:42",
        "Use Rebalance now",
        "Rebalance now moves the band without waiting for the configured delay. An ordinary move does not balance by swapping."
      ],
      [
        "00:51",
        "Know the costs of a move",
        "A normal band move costs gas. Returned principal from a manual re-mint can incur the 1% exit fee."
      ],
      [
        "01:00",
        "Review and verify settings",
        "Confirm your own wallet prompt. Then check the stored settings and actual minted band."
      ],
      [
        "01:08",
        "Position settings workflow",
        "Next: adding more funds."
      ]
    ]
  },
  {
    "id": "e10",
    "group": "easy",
    "title": "Add more funds",
    "outcome": "Increase an existing single-band position without changing its range.",
    "seconds": 61,
    "docs": "guide",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Add more funds",
        "Use Add funds on an eligible existing single band."
      ],
      [
        "00:04",
        "Choose the correct position",
        "Find the band card and select Add funds. V2 shapes are grown by opening a second position."
      ],
      [
        "00:13",
        "Inside range: both tokens",
        "If price is inside the existing band, both tokens are required to mint more liquidity."
      ],
      [
        "00:21",
        "Outside range: one token may suffice",
        "If price has crossed a band edge, the position can take only the appropriate one-sided asset."
      ],
      [
        "00:29",
        "Enter and review the ratio",
        "Enter an amount on one side. The form fills the other at the ratio the current range needs."
      ],
      [
        "00:39",
        "Review fees and unused funds",
        "IBEX charges 1% on the used deposit amount. Unused tokens are returned; wallet gas is additional."
      ],
      [
        "00:48",
        "Review and confirm in your wallet",
        "Review token approvals if required, then the Add funds action. Check the resulting liquidity and range."
      ],
      [
        "00:57",
        "Add funds workflow",
        "Next: claiming your earnings."
      ]
    ]
  },
  {
    "id": "e11",
    "group": "easy",
    "title": "Collect earnings and rewards",
    "outcome": "Understand claiming, payouts and the distinction from compounding.",
    "seconds": 56,
    "docs": "compound",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Collect earnings and rewards",
        "Check which income lane your position uses before claiming."
      ],
      [
        "00:04",
        "Know what the position earns",
        "Fee-lane positions earn trading fees; eligible staked gauged positions earn UP instead."
      ],
      [
        "00:13",
        "Understand the compounding flag",
        "At moves, eligible fees can be reinvested. Other-token fees and UP rewards are paid out; nothing compounds between moves."
      ],
      [
        "00:24",
        "Claim accrued rewards",
        "Use Claim rewards on a gauged position, or the applicable claim control for your fee-lane position."
      ],
      [
        "00:34",
        "Claiming is not withdrawing",
        "Claiming costs wallet gas, without an additional IBEX claim fee. Principal remains in your position."
      ],
      [
        "00:43",
        "Review and verify the payout",
        "Review the income, confirm the wallet prompt and check the received assets and collected figures."
      ],
      [
        "00:52",
        "Claiming workflow",
        "Next: withdrawing and closing a position."
      ]
    ]
  },
  {
    "id": "e12",
    "group": "easy",
    "title": "Withdraw and close a position",
    "outcome": "Understand the close workflow, withdrawal fees and optional single-token exit.",
    "seconds": 66,
    "docs": "guide",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Withdraw and close a position",
        "Open the position you intend to withdraw."
      ],
      [
        "00:04",
        "Choose Close position",
        "Close position withdraws the entire position, unstakes where relevant and collects owed income."
      ],
      [
        "00:13",
        "Check the one-minute lock",
        "The only ordinary lock is one minute after a deposit. There is no notice period after that."
      ],
      [
        "00:21",
        "Choose the payout assets",
        "Take both tokens, or choose the optional one-token exit. That withdraws first, then swaps the other token."
      ],
      [
        "00:32",
        "Review principal, earnings and costs",
        "The ordinary exit fee is 1% on principal, not earnings. Gas and optional pool swap costs apply."
      ],
      [
        "00:42",
        "Review and confirm the close",
        "Confirm your own wallet prompt. Review the optional swap separately and check your wallet balances after confirmation."
      ],
      [
        "00:52",
        "Verify the closed position",
        "Use My positions to check the closed record, total in and out, keeper gas and result."
      ],
      [
        "01:01",
        "You completed Easy Mode",
        "That completes the Easy Mode lifecycle. Next up: IBEX Expert Mode."
      ]
    ]
  },
  {
    "id": "x01",
    "group": "expert",
    "title": "Expert Mode: choose a shape",
    "outcome": "Find the advanced controls and understand each liquidity shape.",
    "seconds": 57,
    "docs": "shapes",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Expert Mode: choose a shape",
        "Expert Mode offers custom bands and advanced liquidity shapes."
      ],
      [
        "00:04",
        "Switch to Expert Mode",
        "Open the selected pool’s deposit form, switch to Expert Mode and choose your shape."
      ],
      [
        "00:13",
        "Four distinct liquidity shapes",
        "A spot band surrounds price; Curve stacks ranges; Bid-ask splits flanks; Limit sits on one side."
      ],
      [
        "00:25",
        "Understand the available actions",
        "Only plain bands support compounding and Add funds. Limit orders stay fixed; Curve and Bid-ask re-cut groups."
      ],
      [
        "00:34",
        "Check pool eligibility",
        "Eligible V4 pools support advanced shapes and stops. Own-price V4 pools accept plain bands only, without stops."
      ],
      [
        "00:44",
        "Review the keeper gas requirement",
        "Group re-cuts cost more gas than band moves. Review the estimate and confirm your keeper tank is funded."
      ],
      [
        "00:53",
        "Expert Mode overview",
        "Next: custom bands and the historical simulator."
      ]
    ]
  },
  {
    "id": "x02",
    "group": "expert",
    "title": "Custom bands and simulator",
    "outcome": "Configure custom width and delay, then inspect a historical replay.",
    "seconds": 84,
    "docs": "bands",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Custom bands and simulator",
        "Start from the Expert Mode plain-band form."
      ],
      [
        "00:04",
        "Set width, delay and auto flags",
        "Instead of a preset, configure custom width, delay, rebalance and eligible fee compounding."
      ],
      [
        "00:14",
        "Inspect tick-rounded edges",
        "Ranges snap to whole tick spacings. Check the actual lower and upper edges before signing."
      ],
      [
        "00:23",
        "Width and delay change exposure",
        "Narrower and faster can concentrate liquidity but increase churn; wider or slower changes the time in range."
      ],
      [
        "00:31",
        "Open the public Simulator",
        "From Pools choose Simulator, then a pool with recorded history. No wallet is needed for the replay."
      ],
      [
        "00:39",
        "Configure the replay",
        "Set Period, Band width, Rebalance delay, Amount and your income lane where offered."
      ],
      [
        "00:49",
        "Inspect modeled bands and price",
        "The purple boxes show the ranges held over the replay’s five-minute steps. Plain bands only; no shapes or stops."
      ],
      [
        "01:00",
        "Read Detail and net versus holding",
        "Expand Detail for income, position versus holding, moves, range time, keeper gas and entry/exit fee estimates."
      ],
      [
        "01:12",
        "Check costs before depositing",
        "A move’s gas is independent of your position size. Historical income is an estimate, never a forecast."
      ],
      [
        "01:20",
        "Custom band workflow",
        "Next: placing a limit buy."
      ]
    ]
  },
  {
    "id": "x03",
    "group": "expert",
    "title": "Place a limit buy",
    "outcome": "Place a fixed single-sided buy range below the current price.",
    "seconds": 66,
    "docs": "shapes",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Place a limit buy",
        "A limit buy starts below the market and holds only the quote token."
      ],
      [
        "00:04",
        "Configure a buy order",
        "In Expert Mode select Limit and Buy. Set the width; use the quote token, such as USDG. The order starts next to the current price."
      ],
      [
        "00:14",
        "Check the range below price",
        "The buy range starts just below the current price. Review its drawn edges before you sign."
      ],
      [
        "00:22",
        "Watch gradual conversion",
        "The order converts USDG into WETH as trades cross the band; it is fully crossed only after price passes the far edge."
      ],
      [
        "00:33",
        "Income only as trades fill",
        "The range earns while trading through it, and never moves. Unsettled conversion can reverse if price returns."
      ],
      [
        "00:42",
        "Optional settlement and expiry",
        "Choose settle to wallet on full fill or set an expiry in hours. Both depend on keeper gas and checks."
      ],
      [
        "00:53",
        "Review and confirm the order",
        "Check the token, direction, width, settlement settings, gas and applicable entry or exit fees."
      ],
      [
        "01:02",
        "Limit buy workflow",
        "Next: placing a limit sell."
      ]
    ]
  },
  {
    "id": "x04",
    "group": "expert",
    "title": "Place a limit sell and optional stop",
    "outcome": "Configure a fixed sell range above price and understand an optional stop.",
    "seconds": 86,
    "docs": "shapes",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Place a limit sell and optional stop",
        "A limit sell holds the base asset and waits above the market."
      ],
      [
        "00:04",
        "Configure the sell order",
        "In Expert Mode select Limit and Sell. Use the base asset, such as WETH, and review the side and width."
      ],
      [
        "00:14",
        "Check the range above price",
        "The sell range starts just above price, holds WETH, and earns no trade income until price enters."
      ],
      [
        "00:21",
        "Watch the range fill",
        "Trades progressively exchange WETH into USDG. A full cross leaves quote tokens; the position never moves."
      ],
      [
        "00:31",
        "Set an optional sell stop",
        "A sell order can carry a stop below current price, set at entry or later on its card."
      ],
      [
        "00:41",
        "Review allowance and costs",
        "Set an allowance from 0.1% to 10% below fair price. Stops need live and five-minute price checks, gas and viable liquidity."
      ],
      [
        "00:52",
        "Updated eligible V4 stops",
        "On V4, reference-market live and five-minute prices must also pass. Own-price V4 pools do not carry stops."
      ],
      [
        "01:04",
        "Expert Mode Panic Sell on a band",
        "For an eligible plain band, Expert Mode takes an absolute stop price below the band. The same execution checks apply."
      ],
      [
        "01:13",
        "Review and monitor",
        "Check the fixed range, stop, settlement, allowance, gas and wallet prompts. Stop execution is not guaranteed."
      ],
      [
        "01:22",
        "Limit sell workflow",
        "Next: settlement, expiry and cancellation."
      ]
    ]
  },
  {
    "id": "x05",
    "group": "expert",
    "title": "Settle, expire or cancel a limit order",
    "outcome": "Understand the order lifecycle and how to withdraw what the order currently holds.",
    "seconds": 65,
    "docs": "shapes",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Settle, expire or cancel a limit order",
        "Open the limit order card to see current holdings and settings."
      ],
      [
        "00:04",
        "Read order status",
        "Review the fixed range, asset mix, settle-on-fill option and any configured expiry."
      ],
      [
        "00:14",
        "Understand a full cross",
        "An order is fully crossed when price passes the far edge. If it is not settled, conversion can reverse."
      ],
      [
        "00:22",
        "Two keeper settlement paths",
        "If requested, full-fill settlement needs spot and five-minute averages past the range. Expiry returns whatever it holds."
      ],
      [
        "00:33",
        "V4 can hold automatic settlement",
        "V4 reference-price disagreement can hold settlement and allow a filled order to un-fill. Your Cancel is not held by that check."
      ],
      [
        "00:43",
        "Cancel after the first minute",
        "Cancel manually after the first minute, filled or not. An empty gas tank or incident may require manual settlement."
      ],
      [
        "00:53",
        "Review payout and fees",
        "Ordinary settlement or cancellation pays 1% on returned principal, plus applicable gas; earnings have no performance fee."
      ],
      [
        "01:01",
        "Limit order lifecycle",
        "Next: creating a Curve position."
      ]
    ]
  },
  {
    "id": "x06",
    "group": "expert",
    "title": "Create a Curve position",
    "outcome": "Build nested ranges with a concentrated core and wider outer shells.",
    "seconds": 97,
    "docs": "shapes",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Create a Curve position",
        "Curve stacks nested ranges to concentrate liquidity at the centre and extend coverage outward."
      ],
      [
        "00:04",
        "Understand nested liquidity",
        "Each outer shell is twice as wide as the previous one. Liquidity stacks where the ranges overlap."
      ],
      [
        "00:14",
        "How capital is offered to shells",
        "With one to four shells, the fixed offered shares are 100, 60/40, 50/30/20 or 40/30/20/10."
      ],
      [
        "00:24",
        "Configure core width and shells",
        "Select Curve, set core width and number of shells. Review the outer width cap and supply both tokens."
      ],
      [
        "00:35",
        "Check the price reference",
        "Shells use the five-minute average price. The deposit or re-cut waits if spot is outside the core."
      ],
      [
        "00:45",
        "Understand a group re-cut",
        "After price leaves the core for the delay and checks pass, the keeper unwinds and re-cuts the group."
      ],
      [
        "00:56",
        "Centred or adjacent after re-cut",
        "If the smaller token is below 10%, the new shells stack against price, with leftover assets held in a tail."
      ],
      [
        "01:07",
        "Review keeper gas",
        "A three-shell curve re-cut costs roughly 4–5 million gas; check the current cost estimate and tank."
      ],
      [
        "01:16",
        "Know the supported actions",
        "Curve does not compound or accept Add funds; income is paid on a re-cut. Grow using a separate position."
      ],
      [
        "01:25",
        "Review and confirm the group",
        "Check both amounts, the glyph, gas and review your own wallet prompts. Monitor the minted ranges."
      ],
      [
        "01:33",
        "Curve workflow",
        "Next: creating a Bid-ask position."
      ]
    ]
  },
  {
    "id": "x07",
    "group": "expert",
    "title": "Create a Bid-Ask position",
    "outcome": "Build a bid below price and ask above it, without filling the current step.",
    "seconds": 87,
    "docs": "shapes",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Create a Bid-Ask position",
        "Bid-ask places separate liquidity flanks on either side of the price."
      ],
      [
        "00:04",
        "Understand the empty gap",
        "The bid holds quote; the ask holds base. The current tick step is empty and earns nothing while price remains there."
      ],
      [
        "00:14",
        "Set flank width and token amounts",
        "Select Bid-ask, set flank width and supply both tokens. Enter the size you want on each side; they need not be equal."
      ],
      [
        "00:25",
        "Watch price cross a flank",
        "Trades through the ask sell WETH; trades through the bid buy WETH. A full cross leaves one token."
      ],
      [
        "00:38",
        "Re-mint after the full cross",
        "After the delay and checks, the keeper re-mints a single flank against price. No balancing swap."
      ],
      [
        "00:47",
        "Understand the next cycles",
        "One flank alternates after full crosses. Two flanks can return only if the re-cut finds at least 1% in each token."
      ],
      [
        "00:57",
        "Review keeping cost and tank",
        "A group re-cut is more gas-intensive than an ordinary band move. Review indicated costs and gas balance."
      ],
      [
        "01:06",
        "Know the group restrictions",
        "Bid-ask does not compound or accept Add funds. Fee or emission income is paid out on a re-cut."
      ],
      [
        "01:15",
        "Review and confirm the group",
        "Check the glyph, separate asset amounts, delay, gas and wallet prompts, then monitor the flanks."
      ],
      [
        "01:23",
        "Bid-Ask workflow",
        "That completes Expert Mode."
      ]
    ]
  },
  {
    "id": "x08",
    "group": "more",
    "title": "List a community pool",
    "outcome": "List an existing eligible pool, without IBEX vetting its tokens.",
    "seconds": 127,
    "docs": "community",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "List a community pool",
        "List an existing eligible pool, without IBEX vetting its tokens."
      ],
      [
        "00:04",
        "Open List a pool",
        "From Pools, choose List a pool. Anyone can list an eligible pool; listing is not approval."
      ],
      [
        "00:12",
        "Enter the pool identifier",
        "For up. or Uniswap V3, use the pool contract address. For V4, enter the pool ID."
      ],
      [
        "00:21",
        "Basic eligibility",
        "The vault checks exchange origin, both token contracts and whether the pool was listed before."
      ],
      [
        "00:31",
        "Extra V4 eligibility",
        "V4 needs a nonzero fixed fee up to 1% or a hook-set fee, and at least one token IBEX can price."
      ],
      [
        "00:42",
        "V4 hooks and native ETH",
        "A hooked pool must have traded and paid LPs. Hooks acting on withdrawals or taking a deposit cut are refused."
      ],
      [
        "00:53",
        "Review listing cost",
        "The listing fee is 0.002 ETH, nonrefundable. Listing also needs network gas; V4 uses two transactions."
      ],
      [
        "01:03",
        "Register and list",
        "After checking the identifier and current fee, review your wallet. V4 registers first, then lists."
      ],
      [
        "01:12",
        "Find the listed pool",
        "After listing, your pool appears under Community pools. New up. and V3 pools need five minutes of history."
      ],
      [
        "01:22",
        "Understand price and depth checks",
        "Where a deep reference exists, community deposits are held at 5% or more disagreement. V4 has tighter checks."
      ],
      [
        "01:33",
        "Verify the tokens yourself",
        "Names can be copied. Buy-tax tokens work; tax on every transfer or wallet-to-wallet transfers makes deposits fail."
      ],
      [
        "01:44",
        "Understand hook and keeper risks",
        "Hooks can block deposits, keeping or stops, take fees or increase gas. Community keeper failures can pause automation."
      ],
      [
        "01:55",
        "Check before your first deposit",
        "A listing is not an audit. Review token addresses, depth, price source, hook, applicable fees and risks."
      ],
      [
        "02:03",
        "Keep learning",
        "Read the related Docs and check the current app before acting."
      ]
    ]
  },
  {
    "id": "r01",
    "group": "more",
    "title": "Concentrated liquidity for beginners",
    "outcome": "Understand a liquidity band and the trade you are actually making.",
    "seconds": 76,
    "docs": "mm",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Concentrated liquidity for beginners",
        "Understand a liquidity band and the trade you are actually making."
      ],
      [
        "00:04",
        "What providing liquidity means",
        "You make a market, not a loan: traders exchange the two assets against your available liquidity."
      ],
      [
        "00:13",
        "Concentrating the same capital",
        "A narrower band concentrates liquidity into fewer prices, increasing depth there. Outside the band it is inactive."
      ],
      [
        "00:23",
        "Why width matters",
        "A narrow band can earn more per dollar while active, but price can exit sooner. A wide band covers more prices."
      ],
      [
        "00:33",
        "The asset mix changes with price",
        "In a WETH / USDG band, rising WETH price gradually sells WETH into USDG. Falling price does the reverse."
      ],
      [
        "00:44",
        "Outside the band",
        "When the band is crossed, the position holds one token. Swap-fee income resumes only when trades return to the range."
      ],
      [
        "00:53",
        "How income works",
        "Uniswap V3/V4 earn swap fees. On a gauged up. pool, staked positions earn UP instead of swap fees."
      ],
      [
        "01:02",
        "Understand the trade-off",
        "Liquidity can lose to holding, especially during a directional move. Income is not guaranteed profit."
      ],
      [
        "01:12",
        "Keep learning",
        "Read the related Docs and check the current app before acting."
      ]
    ]
  },
  {
    "id": "r02",
    "group": "more",
    "title": "Snuggle vs traditional rebalancing",
    "outcome": "See what changes when a liquidity manager moves a band without a balancing swap.",
    "seconds": 82,
    "docs": "snuggle",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Snuggle vs traditional rebalancing",
        "See what changes when a liquidity manager moves a band without a balancing swap."
      ],
      [
        "00:04",
        "Price has left the band",
        "After a fall through the band, a WETH / USDG position has bought the falling WETH and holds WETH."
      ],
      [
        "00:12",
        "Traditional recentering swaps inventory",
        "A swap-based recenter sells some WETH to restore the ratio and mint a two-sided band at the new price."
      ],
      [
        "00:22",
        "Why the swap matters",
        "The balancing sale crystallises part of the divergence loss. It also brings swap fees, slippage and MEV exposure."
      ],
      [
        "00:32",
        "IBEX moves beside price",
        "IBEX withdraws and re-mints the existing one-sided inventory next to price; it does not balance by swapping."
      ],
      [
        "00:42",
        "What if price returns?",
        "If price returns through the new band, the liquidity sells WETH as it rises and earns eligible pool income."
      ],
      [
        "00:52",
        "Compare the trade-off",
        "A centred position can earn when trades touch it; an adjacent band waits for re-entry. Both can lose against holding."
      ],
      [
        "01:02",
        "No guarantee against loss",
        "A trend can still sell the rising asset or accumulate a falling one. Gas, fees and market risks remain."
      ],
      [
        "01:11",
        "Open-source origins",
        "IBEX adapts Snuggle’s open-source vault for Robinhood Chain and up. gauges. The mechanism is not an IBEX invention."
      ],
      [
        "01:18",
        "Keep learning",
        "Read the related Docs and check the current app before acting."
      ]
    ]
  },
  {
    "id": "r03",
    "group": "more",
    "title": "Fees, risk and measuring results",
    "outcome": "Understand what is charged and how to read performance against holding.",
    "seconds": 84,
    "docs": "fees",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Fees, risk and measuring results",
        "Understand what is charged and how to read performance against holding."
      ],
      [
        "00:04",
        "The two IBEX charges",
        "IBEX charges 1% on used entry funds and 1% on paid-out principal. Earnings have no performance fee."
      ],
      [
        "00:14",
        "Other costs still apply",
        "Wallet gas, keeper gas and optional swaps cost money. A stop pays 1% of its resulting principal proceeds."
      ],
      [
        "00:24",
        "Ordinary moves and exceptions",
        "Retained principal during a normal band move is not charged entry or exit fees. Gas still applies."
      ],
      [
        "00:33",
        "APR is not your net result",
        "APR income annualises recorded fees or emissions before IL and gas. Historical daily return is not a forecast."
      ],
      [
        "00:43",
        "Compare like with like",
        "A hypothetical position can collect income and still finish below holding the original assets."
      ],
      [
        "00:53",
        "A directional market can hurt",
        "Concentrated liquidity sells the rising asset and buys the falling one. A prolonged trend can widen the gap to holding."
      ],
      [
        "01:02",
        "Risks beyond price",
        "Smart contracts can contain bugs. Tokens or gauges may fail; stablecoin pegs and liquidity can change."
      ],
      [
        "01:12",
        "Measure before and after",
        "Use position history, income, actual gas and comparison to holding. A positive earned figure alone is not net profit."
      ],
      [
        "01:20",
        "Keep learning",
        "Read the related Docs and check the current app before acting."
      ]
    ]
  },
  {
    "id": "r04",
    "group": "more",
    "title": "Troubleshoot your IBEX position",
    "outcome": "Identify common causes of waiting, failed deposits and paused keeping.",
    "seconds": 83,
    "docs": "guide",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Troubleshoot your IBEX position",
        "Identify common causes of waiting, failed deposits and paused keeping."
      ],
      [
        "00:04",
        "Start with wallet and chain",
        "Check ibex.farm, the wallet account and Robinhood Chain (4663), and that your wallet has ETH for its own gas."
      ],
      [
        "00:12",
        "Check a deposit that will not go through",
        "Review the ratio, token balances, approvals, price checks, pool eligibility and fee or swap quote."
      ],
      [
        "00:22",
        "Position out of range",
        "An out-of-range band can wait normally. Check the minted edges, price, delay and auto-rebalance setting."
      ],
      [
        "00:31",
        "Keeper not moving the band",
        "Read gas status, delay, TWAP and activity caps. At the caps, keeping pauses until the next day."
      ],
      [
        "00:41",
        "Community or V4 checks",
        "V4 price disagreement or missing own-price reads may hold moves. Community failures can pause keeping."
      ],
      [
        "00:51",
        "Stop waiting or not executed",
        "A stop can wait for price checks, allowance, liquidity and gas. It is not a guaranteed sale at the trigger."
      ],
      [
        "01:00",
        "If your position must close",
        "Your own withdrawal is not held by keeper gas or V4 disagreement. Cancel a limit order after the first minute."
      ],
      [
        "01:10",
        "Get help with evidence",
        "Use the relevant Docs. Record the chain, pool ID, public transaction hash and exact error; never share secrets."
      ],
      [
        "01:19",
        "Keep learning",
        "Read the related Docs and check the current app before acting."
      ]
    ]
  },
  {
    "id": "r05",
    "group": "more",
    "title": "Use IBEX with an AI assistant",
    "outcome": "Query pools, depth and positions, and generate a link you check yourself.",
    "seconds": 102,
    "docs": "agents",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Use IBEX with an AI assistant",
        "Query pools, depth and positions, and generate a link you check yourself."
      ],
      [
        "00:04",
        "Open custom connectors",
        "In a compatible AI app, open its custom MCP connector settings. ChatGPT menus and access may vary."
      ],
      [
        "00:13",
        "Enter the official server",
        "Name the connector IBEX, enter the official MCP URL and choose no authentication. Review the trust prompt."
      ],
      [
        "00:23",
        "Four read-only tools",
        "List curated pools, read depth, inspect a public address’s positions, or make a prefilled deposit link."
      ],
      [
        "00:34",
        "Ask for pool depth",
        "Example: “Using IBEX, show me the depth of up. WETH / USDG.” Depth measures a 5% price move."
      ],
      [
        "00:43",
        "Ask about a position",
        "For position data, provide a public wallet address only. The tool can read positions and the gas tank."
      ],
      [
        "00:52",
        "Generate a deposit link",
        "Ask for amount, pool, band and delay. The connector uses token base units, bps and seconds. Check conversion."
      ],
      [
        "01:03",
        "Review the link on IBEX",
        "Open only the official ibex.farm address. The disconnected page shows that the link has form values."
      ],
      [
        "01:11",
        "A link is not a transaction",
        "Review pool, width, delay, amounts, fees and any swap. The read-only connector cannot send transactions."
      ],
      [
        "01:21",
        "Separate developer API",
        "IBEX also offers a developer API for unsigned transaction building, separate from the MCP connector."
      ],
      [
        "01:31",
        "Read data, not advice",
        "Historical settings and pool depth are data, not a ranking or guaranteed return. Verify the human review step."
      ],
      [
        "01:38",
        "Keep learning",
        "Read the related Docs and check the current app before acting."
      ]
    ]
  },
  {
    "id": "r06",
    "group": "more",
    "title": "V4: reference-priced vs own-price",
    "outcome": "Understand the two V4 pricing paths and their different safeguards.",
    "seconds": 81,
    "docs": "pools",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "V4: reference-priced vs own-price",
        "Understand the two V4 pricing paths and their different safeguards."
      ],
      [
        "00:04",
        "Find the V4 pool label",
        "On Pools, select Uniswap V4. The Own price · capped badge identifies the special pricing path."
      ],
      [
        "00:12",
        "Two methods of checking price",
        "Reference-priced V4 compares other IBEX markets. Own-price V4 has only one priced token."
      ],
      [
        "00:22",
        "When reference prices disagree",
        "Deposits, Add funds, keeper moves and manual Rebalance now wait while V4 disagrees with its reference."
      ],
      [
        "00:32",
        "Stop and settlement behavior",
        "Eligible reference-priced V4 supports stops and advanced shapes. A filled order can un-fill before settlement."
      ],
      [
        "00:41",
        "Own-price warning on the pool page",
        "Read the warning. Own-price uses recent reads and may wait after fast price changes."
      ],
      [
        "00:50",
        "Own-price support is narrower",
        "Own-price V4 accepts plain bands only: no Curve, Bid-Ask, limit orders or Panic Sell."
      ],
      [
        "01:00",
        "Review V4 costs and hooks",
        "V4 zaps may use the pool itself or a suitable listed up. or V3 route. If no route works, bring both tokens."
      ],
      [
        "01:09",
        "Check your exit options",
        "Own withdrawal is not held by these price checks. Token or contract problems can still block a transfer."
      ],
      [
        "01:17",
        "Keep learning",
        "Read the related Docs and check the current app before acting."
      ]
    ]
  },
  {
    "id": "r07",
    "group": "more",
    "title": "Fund and manage the V4 read tank",
    "outcome": "Understand the separate ETH balance that pays for own-price pool observations.",
    "seconds": 92,
    "docs": "pools",
    "checked": "2026-12-18",
    "steps": [
      [
        "00:00",
        "Fund and manage the V4 read tank",
        "Understand the separate ETH balance that pays for own-price pool observations."
      ],
      [
        "00:04",
        "Find an own-price pool",
        "Open a pool marked Own price · capped. Its page explains the price observations and restrictions."
      ],
      [
        "00:12",
        "Why the read tank exists",
        "IBEX reads the pool a few times a minute at unpredictable times, using the middle of the last 15 minutes."
      ],
      [
        "00:22",
        "First price and inactive pools",
        "A deep-enough pool is read on day one. Later, readings need paying positions. Request a price once a day for gas."
      ],
      [
        "00:32",
        "Three separate ETH balances",
        "Wallet ETH pays your transactions; keeper gas pays automation; a read tank pays own-price observations."
      ],
      [
        "00:41",
        "Fund before depositing",
        "The own-price deposit form shows the required read-tank amount. Fund it in its own transaction before deposit."
      ],
      [
        "00:51",
        "How daily cost is shared",
        "The Docs estimate 0.0013 ETH per pool per day, split equally among positions paying when each charge occurs."
      ],
      [
        "01:01",
        "Observe the caps",
        "Own-price requires at least $25 per deposit or add. A position is capped at $500 when money goes in."
      ],
      [
        "01:10",
        "Manage and withdraw the tank",
        "Review your read balance on Dashboard. You can take back unused ETH; an empty tank holds adds and rebalances."
      ],
      [
        "01:20",
        "Know the extra risk",
        "A small pool can be held at a manipulated price long enough to influence its own reference. Caps do not remove risk."
      ],
      [
        "01:28",
        "Keep learning",
        "Read the related Docs and check the current app before acting."
      ]
    ]
  }
] as Lesson[]
