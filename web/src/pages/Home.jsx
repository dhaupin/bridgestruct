/**
 * pages/Home.jsx - the bridgestruct landing.
 *
 * usePageMeta lives in the component BODY (calling it inside another effect was
 * an invalid hook call), and the .code block carries the token classes the docs
 * Rouge output shares.
 */
import usePageMeta from '../hooks/usePageMeta.js'
import site, { routeMeta } from '../site.js'

export default function Home() {
  const meta = routeMeta('/')
  usePageMeta({ siteUrl: site.url, path: '/', title: meta.title, description: meta.description })
  return (
    <>
      <section className="hero">
        <div className="wrap">
          <p className="eyebrow">{site.name}</p>
          <h1>{site.tagline}</h1>
          <p className="lede">{site.description}</p>
          <div className="cta-row">
            <a className="btn btn-primary" href={`${site.docs.url}/`}>Read the docs</a>
            <a className="btn btn-ghost" href={site.repo}>See the repo</a>
          </div>
          <pre className="code">
            <span className="cm"># install, then point it at a key</span>{'\n'}
            npm install -g bridgestruct{'\n'}
            export <span className="k">BRIDGESTRUCT_OPENHANDS_KEY</span>=&quot;your key&quot;{'\n'}
            {'\n'}
            <span className="cm"># read the newest turns of a conversation</span>{'\n'}
            bridgestruct openhands last &lt;id&gt;{'\n'}
            {'\n'}
            <span className="cm"># follow it, then forward what arrives into another service</span>{'\n'}
            bridgestruct openhands follow &lt;id&gt; --interval=5000{'\n'}
            bridgestruct route openhands &lt;from-id&gt; openhands &lt;to-id&gt; --once
          </pre>
        </div>
      </section>

      <section className="section">
        <div className="wrap">
          <p className="eyebrow">one shape</p>
          <h2>Six verbs, whichever service answers</h2>
          <p className="lede">
            <code>list</code>, <code>read</code>, <code>send</code>, <code>start</code>,
            {' '}<code>status</code> and <code>subscribe</code>. Every adapter returns the same
            message shape, so a script that reads one service reads them all, and a fix to one
            adapter reaches every caller.
          </p>
        </div>
      </section>

      <section className="section">
        <div className="wrap">
          <p className="eyebrow">two-way</p>
          <h2>Read after a cursor, and forward what is new</h2>
          <p className="lede">
            A cursor read returns only what arrived since the last one. A subscription polls with
            that cursor, persists it, and backs off when a service is unhappy. An outbox records
            what you sent, so a router can carry a conversation from one service into another
            without echoing its own words back.
          </p>
        </div>
      </section>

      <section className="section">
        <div className="wrap">
          <p className="eyebrow">today</p>
          <h2>OpenHands is real. The rest are slots.</h2>
          <p className="lede">
            OpenHands Cloud is implemented and tested. Freebuff, Vant and Kilo Cloud are declared
            slots: no capability, no endpoint, a clear refusal. A slot becomes an adapter the day
            its API contract is verified, and not before.
          </p>
          <div className="cta-row">
            <a className="btn btn-ghost" href={`${site.docs.url}/`}>How a service is added</a>
          </div>
        </div>
      </section>
    </>
  )
}
