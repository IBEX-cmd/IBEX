import './docs.css'
import head from './assets/ibex-head-dark.png'
import wordmark from './assets/ibex-wordmark-dark.png'
import feather from './assets/feather-dark.png'

const VAULT = '0xa5D95aF71BBA66b1f3B31DB657b5fA76F9c5f8Ed'
const GAS_BANK = '0x78F6e54Bd2bd433AC13Ac7eb55E7321a34C68Fa1'
const ZAP = '0xA92484ba725EE6C149C99ef7d109521774219011'
const scan = (a: string) => `https://robinhoodchain.blockscout.com/address/${a}`

const SECTIONS = [
  ['what', 'What IBEX does'],
  ['mm', 'Providing liquidity is market making'],
  ['bands', 'Bands, and why width is the whole decision'],
  ['deposit', 'Ways to get in'],
  ['keeping', 'Keeping'],
  ['compound', 'Compounding and claiming'],
  ['gas', 'Gas'],
  ['fees', 'Fees'],
  ['risk', 'What this does not protect you from'],
  ['custody', 'Custody'],
  ['contracts', 'Contracts'],
]

export default function Docs({ onHome }: { onHome: () => void }) {
  return (
    <div className="docs">
      <header className="dnav">
        <button className="dbrand" onClick={onHome}>
          <img src={head} alt="" aria-hidden="true" />
          <img className="dword" src={wordmark} alt="IBEX" />
          <img src={feather} alt="" aria-hidden="true" />
        </button>
        <a className="dlaunch" href="#/app">Launch App →</a>
      </header>

      <main className="dbody">
        <h1>How IBEX works</h1>
        <p className="dlede">
          Everything below describes what the contracts actually do today.
          Where something is planned rather than built, it says so.
        </p>

        <nav className="dtoc">
          {SECTIONS.map(([id, label]) => (
            <button key={id} onClick={() =>
              document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' })}>
              {label}
            </button>
          ))}
        </nav>

        <h2 id="what">What IBEX does</h2>
        <p>
          IBEX runs concentrated liquidity positions on Robinhood Chain so you
          do not have to babysit them. You choose a pool and a price band, and a
          keeper moves that band as the market moves, so your capital keeps
          working instead of drifting out of range and sitting idle. The
          position stays yours throughout — IBEX never takes custody.
        </p>

        <h2 id="mm">Providing liquidity is market making</h2>
        <p>
          It helps to be clear about what you are actually doing, because the
          word "yield" hides it. When you provide liquidity to a pool, you are
          making a market: you post an offer to buy the falling asset and sell
          the rising one, continuously, at every price inside your band. Traders
          take the other side, and you are paid a fee on each trade that touches
          your liquidity.
        </p>
        <p>
          You are not lending, and there is no borrower paying you interest. Your
          income is the spread you collect from flow passing through your band —
          exactly like a market maker on any exchange — plus whatever emissions
          the pool's gauge distributes.
        </p>
        <p>
          The concentrated part is the modern refinement. Older pools spread your
          capital across every price from zero to infinity, most of which never
          trades. A concentrated pool lets you place all of it in a narrow band
          around the current price, so the same money backs far more volume and
          earns far more fees. Halve the width and you roughly double the fee
          rate on that capital.
        </p>
        <p>
          The catch is symmetric: liquidity only earns while price is inside the
          band. Outside it you earn nothing and hold one token — whichever side
          the market ran away from. That is the trade concentration makes, and
          it is why the band is the only decision that really matters.
        </p>

        <h2 id="bands">Bands, and why width is the whole decision</h2>
        <p>
          A band is just a price floor and ceiling. Narrow bands earn more per
          unit of capital and fall out of range sooner. Wide bands earn less and
          survive bigger moves. There is no width that is right for every pool;
          it depends on how that pool actually behaves.
        </p>
        <p>
          IBEX recommends widths from recorded behaviour rather than intuition.
          A recorder polls each pool continuously; a model then replays how a
          position of a given width would have fared under the keeper's own
          rebalancing rules — fees earned, emissions, rebalance costs, time spent
          in range — and reports a net figure per day for three profiles:
          conservative, balanced and aggressive. Those numbers are estimates from
          the recent past, not forecasts, and the interface shows them as they
          come out, including when they are negative.
        </p>
        <p>
          If you would rather set width yourself, expert mode exposes the raw
          inputs and gets out of the way.
        </p>

        <h2 id="deposit">Ways to get in</h2>
        <p>
          <strong>Both tokens.</strong> The ordinary case. You supply both sides
          and the position is placed centred on the current price. Whatever the
          band's ratio does not consume is returned to you in the same
          transaction.
        </p>
        <p>
          <strong>One token — single-sided.</strong> You can deposit just one
          side. The band is then placed entirely above or below the current
          price, depending on which token you brought, and it holds only that
          token to start with. This behaves like a resting limit order that earns
          while it waits: as price moves into your band, your token is sold into
          the other one, gradually, at progressively better prices, and you
          collect fees on every trade that does it. If price never reaches you,
          nothing is converted and you can withdraw exactly what you put in,
          minus nothing.
        </p>
        <p>
          It is a genuinely useful primitive. Want to accumulate WETH with USDG
          below the market? Deposit USDG single-sided under the price. You are
          paid to wait, instead of paying for the privilege.
        </p>
        <p>
          <strong>Wrapping ETH.</strong> If a pool wants WETH and you hold native
          ETH, the deposit screen offers to wrap the shortfall for you before
          depositing, so it is one flow rather than a detour.
        </p>
        <p>
          <strong>Zap.</strong> If what you hold does not match what the band
          needs, the app offers to sell the difference for you first. It works
          out the exact split the band requires, sells that slice on the pool's
          own router, and hands both sides straight back to your wallet — then
          the deposit runs as normal. It costs one extra signature.
        </p>
        <p>
          Two things about it are worth knowing. It is a separate contract that
          never touches the vault, and it is handed <em>only</em> the slice
          being sold, never your whole deposit — so the approval you grant is
          the smallest one that does the job. And it must end every call
          holding nothing: it sweeps both tokens back to you and reverts if so
          much as a wei stays behind. It also refuses to sell for less than a
          floor you set, so a bad price makes the swap fail rather than fill.
        </p>

        <h2 id="keeping">Keeping</h2>
        <p>
          When price leaves your band, the vault re-centres the position around
          the new price. Three things govern that:
        </p>
        <p>
          <strong>It reads a time-weighted average, not spot.</strong> The
          decision is made against a TWAP taken on-chain, so a single wick or a
          momentary manipulation does not move your position. A deposit is also
          refused if spot and TWAP disagree too much, which is a cheap defence
          against being placed into a distorted market.
        </p>
        <p>
          <strong>You can make it wait.</strong> A delay means price must stay
          outside the band for that long before the keeper acts. Zero is
          responsive and pays more in swap fees; an hour rides out noise and
          spends more time out of range. This is a real trade-off and yours to
          set.
        </p>
        <p>
          <strong>There is a ceiling on activity.</strong> Rebalances are capped
          per position per day, so a violent market cannot grind your capital
          away in fees. If the cap is hit, keeping pauses until the next day.
        </p>
        <p>
          You can also rebalance by hand whenever you like, and you can change
          width, delay, auto-rebalance and auto-compound on a live position
          without withdrawing.
        </p>

        <h2 id="compound">Compounding and claiming</h2>
        <p>
          Trading fees and gauge emissions accrue to the position. With
          auto-compound on, they are folded back in at each rebalance, so the
          position grows itself. With it off, they are paid out and you claim
          whenever you want — as often as you like, at no charge beyond gas.
        </p>
        <p>
          Worth knowing: compounding into a position that is losing to
          impermanent loss adds to the losing side. Compounding is not a
          guarantee of growth, only of reinvestment.
        </p>

        <h2 id="gas">Gas</h2>
        <p>
          The keeper spends gas on your behalf, so you prepay a small amount into
          a tank that only you can top up and only you can withdraw from. Each
          action measures the gas it actually consumed and charges your tank at a
          capped price — the cap means a gas spike cannot drain you. Every charge
          is an on-chain event you can audit.
        </p>
        <p>
          If the tank falls below its floor, keeping pauses for your positions.
          Nothing is lost and nothing is liquidated; it simply stops rebalancing
          until you refill. The app shows the balance and the state.
        </p>

        <h2 id="fees">Fees</h2>
        <p>
          A <strong>4% performance fee</strong> on earnings only — trading fees
          and emissions — never on principal. No deposit fee, no withdrawal fee,
          no management fee, nothing charged for claiming.
        </p>
        <p>
          Rebalancing also pays ordinary swap fees to the pool itself. That is a
          cost of the strategy, not an IBEX charge, and on an active position it
          is usually the larger number. It is included in the recommender's
          estimates.
        </p>

        <h2 id="risk">What this does not protect you from</h2>
        <p>
          Concentrated liquidity is a trade, not a savings account, and it can
          lose to simply holding the two tokens. Automation changes how well the
          trade is executed; it does not change what the trade is.
        </p>
        <div className="callout">
          <p>
            We ran two positions of our own on the UP/WETH pool for eight and ten
            days. UP appreciated 1.83× against WETH over that period. A
            concentrated position mechanically sells whatever is rising, so our
            UP holdings fell from 771 to 102 and from 1,790 to 257 while the WETH
            side barely grew. Across 142 rebalances both positions finished
            roughly <strong>51% below simply holding</strong> the tokens we
            started with, and the emissions we earned did not close the gap.
          </p>
        </div>
        <p>
          That is impermanent loss on a strongly trending pair, plus the swap
          fees every rebalance pays. Rebalancing more often makes it worse, not
          better, because each re-centring realises a little more of the same
          loss. No manager can repeal this. What automation can do is keep you in
          range while a pair trades around a level, and widen your band when a
          trend starts so that less of the move is realised.
        </p>
        <p>
          The honest guidance: concentrated liquidity suits pairs that oscillate
          and generate fees. It suits a strong directional move badly. If you
          expect one token to run, hold it — do not provide liquidity with it.
        </p>
        <p>
          Other things that can go wrong: a smart contract can have bugs, ours
          included; a pool's gauge can stop emitting; a token can behave
          unexpectedly, including taking a cut of every transfer; and a keeper
          that runs out of gas stops keeping.
        </p>

        <h2 id="custody">Custody</h2>
        <p>
          Positions belong to the address that opened them. The keeper is
          authorised to rebalance and to claim — nothing more. It cannot
          withdraw, cannot send funds anywhere else, and cannot be redirected.
          You can withdraw in full at any time without asking anyone, and the gas
          tank is withdrawable on the same terms.
        </p>

        <h2 id="contracts">Contracts</h2>
        <ul className="dlinks">
          <li><a href={scan(VAULT)} target="_blank" rel="noreferrer">Vault</a>
            <code>{VAULT}</code></li>
          <li><a href={scan(GAS_BANK)} target="_blank" rel="noreferrer">Gas meter</a>
            <code>{GAS_BANK}</code></li>
          <li><a href={scan(ZAP)} target="_blank" rel="noreferrer">Zap</a>
            <code>{ZAP}</code></li>
        </ul>
        <p className="dsmall">
          Chain 4663. Read the source on the explorer before you deposit.
        </p>
      </main>

      <footer className="dfoot">
        <button className="dback" onClick={onHome}>← IBEX</button>
        <span>Non-custodial · Chain 4663</span>
      </footer>
    </div>
  )
}
