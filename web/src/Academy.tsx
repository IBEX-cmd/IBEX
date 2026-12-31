import { useEffect } from 'react'
import './docs.css'
import Wordmark from './Wordmark'
import { footChains, route } from './chainfacts'
import { LESSONS, type Lesson } from './lessons'

const GROUPS: [Lesson['group'], string][] = [['start', 'Getting started'], ['easy', 'Easy mode'], ['expert', 'Expert mode'], ['more', 'More topics']]
const length = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

/** '#/academy': short videos of single tasks, served from web/public/academy. A video is fetched only when its
 *  play button is pressed (preload="none"); its captions are in the picture, and the same words stand under it. */
export default function Academy({ onHome }: { onHome: () => void }) {
  useEffect(() => { window.scrollTo(0, 0) }, [])
  return (
    <div className="docs">
      <header className="dnav">
        <a className="dtoplink" href={route('/docs')}>Docs</a>
        <button className="dbrand" onClick={onHome} aria-label="IBEX — home">
          <Wordmark className="dword" />
        </button>
        <a className="dlaunch" href={route('/pools')}>Launch App →</a>
      </header>
      <main className="dbody">
        <h1>Video Academy</h1>
        <p className="dlede">
          Short videos, one task each. They have no sound: the captions are in the picture.
        </p>
        <p className="dsmall">
          Each video shows IBEX as it was on the date under it. Screens that need a connected wallet are drawings,
          not recordings, and say so. The figures shown are examples from that day, not advice. Where a video and
          the <a href={route('/docs')}>Docs</a> differ, the Docs are right.
        </p>
        {/* the owner's approved line (2026-12-29, the list's A8) */}
        <p className="dsmall">
          These videos show IBEX on Robinhood Chain. On Base the app works the same way, without up., UP and
          the Simulator.
        </p>
        {GROUPS.map(([g, name]) => (
          <section key={g}>
            <h2>{name}</h2>
            {/* numbered through the whole set, as the videos' own end cards number them ("18 Custom bands…") */}
            {LESSONS.filter((l) => l.group === g).map((l) => (
              <article className="dvideo" key={l.id} id={l.id}>
                <h3>{LESSONS.indexOf(l) + 1}. {l.title} <span className="dsmall">{length(l.seconds)}</span></h3>
                <p>{l.outcome}</p>
                <video controls playsInline preload="none" poster={`/academy/${l.id}.jpg`}>
                  <source src={`/academy/${l.id}.mp4`} type="video/mp4" />
                </video>
                <p className="dsmall">
                  Checked against the site on {l.checked} · <a href={route(`/docs/${l.docs}`)}>Read this in the Docs</a>
                </p>
                <details>
                  <summary>The video's text</summary>
                  <ol className="dsteps">
                    {l.steps.map(([at, head, text]) => (
                      <li key={at}><span className="dsmall">{at}</span> <strong>{head}.</strong> {text}</li>
                    ))}
                  </ol>
                </details>
              </article>
            ))}
          </section>
        ))}
      </main>
      <footer className="dfoot">
        <button className="dback" onClick={onHome}>← IBEX</button>
        <span>© 2026 IBEX · {footChains()}</span>
      </footer>
    </div>
  )
}
