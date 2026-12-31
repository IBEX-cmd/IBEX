import './landing.css'
import hero from './assets/ibex-hero.webp'
import tagline from './assets/ibex-tagline.png'
import Wordmark from './Wordmark'
import { FACTS, footChains, route, SHIPPED_LINK, switchLinks } from './chainfacts'
import { NET } from './net'

/** Deliberately spare. The lockup and the photograph carry it; anything that
 *  needs explaining — mechanics, fees, risks — lives in the docs. */
export default function Landing({ onLaunch }: { onLaunch: () => void }) {
  return (
    <div className="landing">
      <header className="top">
        <div className="lockup">
          <div className="marks">
            <Wordmark className="wordmark" />
            <img className="tagline" src={tagline} alt="Built to climb" />
            {/* the owner's approved line (2026-12-29, the list's A6): shown from the day a second chain is in the switch */}
            {switchLinks('/pools').length > 0 && <span className="livechains">Live on Robinhood Chain and Base.</span>}
          </div>
        </div>
        <button className="primary" onClick={onLaunch}>Launch App</button>
      </header>

      <div className="hero-wrap">
        <img className="hero-img" src={hero} alt="" aria-hidden="true" />
      </div>

      <footer className="lfoot">
        <nav className="flinks">
          <a href={route('/docs')} {...SHIPPED_LINK}>Docs</a>
          <a href={route('/academy')} {...SHIPPED_LINK}>Video Academy</a>
          <a href={`${FACTS.scan}/address/${NET.vault2}`}
            target="_blank" rel="noreferrer">Contracts</a>
          <a href="https://github.com/IBEX-cmd/IBEX" target="_blank" rel="noreferrer">GitHub</a>
          <a href="https://x.com/IBEX_Robinhood" target="_blank" rel="noreferrer">X</a>
          <a href="https://t.me/IBEX_Portal" target="_blank" rel="noreferrer">Telegram</a>
          <a href="https://discord.com/invite/jbxqczaDVw" target="_blank" rel="noreferrer">Discord</a>
          <a href={route('/docs/terms')} {...SHIPPED_LINK}>Terms</a>
        </nav>
        {/* Accurate as of now: Claude proposes bands, the deterministic keeper
            executes. Revisit once the manager clears its validation gate. */}
        <span className="managed">
          <svg className="sparkmark" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 3.2 13.7 9 19.5 10.7 13.7 12.4 12 18.2 10.3 12.4 4.5 10.7 10.3 9 Z"
              fill="currentColor"/>
            <path d="M18.4 15.4 19.2 17.9 21.7 18.7 19.2 19.5 18.4 22 17.6 19.5 15.1 18.7 17.6 17.9 Z"
              fill="currentColor" opacity="0.7"/>
          </svg>
          AI-assisted band recommendations
        </span>
        <span className="muted">© 2026 IBEX · {footChains()}</span>
      </footer>
    </div>
  )
}
