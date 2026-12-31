/**
 * pages/Home.jsx - the bridgestruct landing.
 *
 * The pitch, in the order a stranger needs it: one call, the same call as an
 * enterprise, the plan before an action, whose words these are, the door, then
 * where to install and read. Anything that is decided but not in the tree says
 * so on the page.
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
  const docs = (path) => `${site.docs.url}${path}`
  return (
    <>
      <section className="hero">
        <div className="wrap">
          <p className="eyebrow">{site.name}</p>
          <h1>{site.tagline}</h1>
          <p className="lede">{site.description}</p>
          <div className="cta-row">
            <a className="btn btn-primary" href={docs('/')}>Read the docs</a>
            <a className="btn btn-ghost" href={site.npm || site.repo}>Install from npm</a>
            <a className="btn btn-ghost" href={site.repo}>See the repo</a>
          </div>
          <pre className="code">
            <span className="cm"># the CLI works from 1.0.0: 0.9.0 on npm exits without doing anything</span>{'\n'}
            npm install -g {site.name}{'\n'}
            export <span className="k">BRIDGESTRUCT_OPENHANDS_KEY</span>=&quot;your key&quot;{'\n'}
            {'\n'}
            <span className="cm"># read the newest turns of a conversation</span>{'\n'}
            {site.name} openhands last &lt;id&gt;{'\n'}
            {'\n'}
            <span className="cm"># follow it, then forward what arrives into another service</span>{'\n'}
            {site.name} openhands follow &lt;id&gt; --interval=5000{'\n'}
            {site.name} route openhands &lt;from-id&gt; openhands &lt;to-id&gt; --once
          </pre>
        </div>
      </section>

      <section className="section">
        <div className="wrap">
          <p className="eyebrow">one call</p>
          <h2>It goes out as a traveller and comes back with a receipt</h2>
          <p className="lede">
            A task crosses a boundary in Vant&apos;s <code>tr/1</code> envelope: a version, one
            owner lane, and a policy that can only tighten. The answer comes back with the lane,
            the roles and the repository that let it through, because an answer without them is
            an answer from nowhere.
          </p>
          <pre className="code">
            <span className="k">const</span> decision = poolAdmits({'{'}
            {'\n'}  tree, lane, roleId, permission: <span className="cm">'lane:send'</span>,
            {'\n'}  repository: <span className="cm">'owner/repo'</span>, busy: <span className="k">false</span>,
            {'\n'}{'}'})  <span className="cm">// every missing layer, in one refusal</span>{'\n'}
            <span className="k">await</span> getBridge(<span className="cm">'vant'</span>).send(id, <span className="cm">'run the failing test suite'</span>){'\n'}
            poolReceipt({'{'} ...decision, traveller: <span className="cm">'tr/1 team:qa@agent-7'</span> {'}'})
          </pre>
        </div>
      </section>

      <section className="section">
        <div className="wrap">
          <p className="eyebrow">or the whole enterprise</p>
          <h2>The same shape, from one request to a fleet</h2>
          <p className="lede">
            One call needs no org at all: a bridge and a key send without a tree, a policy or a
            lane. Put the org in front of the same call and it carries org, dept, team, role and
            agent - a role chain that grants, a check that denies by default, one owner and one
            holder at a time - and a hop past its step or byte ceiling refuses before it moves.
            Budgets, audit and hitl are the policy engine&apos;s layer and are not in this cut.
          </p>
          <div className="cta-row">
            <a className="btn btn-ghost" href={docs('/vant-lane/')}>Vant lanes</a>
            <a className="btn btn-ghost" href={docs('/traveller/')}>Travellers</a>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="wrap">
          <p className="eyebrow">a plan first</p>
          <h2>Every action can be planned, and the dry run reaches the gate</h2>
          <p className="lede">
            A plan changes nothing and a commit does, and one function runs both checkpoints in
            the same order, so a dry run cannot lie about what the real call does.{' '}
            <code>plan(action)</code> answers with the verdict, every checkpoint, the estimate and
            the cost, and <code>run(action, {'{'} dryRun: true {'}'})</code> plans again from the
            same action rather than replaying a stale one. The dry run reaches the gate: the key
            checkpoint asks for a verdict and never for a key, so a refusal is the same refusal the
            commit would get.
          </p>
          <p className="lede">
            What a plan cannot know is named rather than guessed: whether an agent is mid-turn is
            the service&apos;s answer at send time, and a provider may refuse at send time for a
            reason no local check can see.
          </p>
        </div>
      </section>

      <section className="section">
        <div className="wrap">
          <p className="eyebrow">whose words</p>
          <h2>The policy engine is pipestruct. The packet is Vant&apos;s.</h2>
          <p className="lede">
            Writes are read, serial, coalescible or squashable, bounded by budget, coalesce,
            squash and pace, with packs where the strictest wins and refusals that are registered
            codes. That is pipestruct, and this library does not build a second one: it ships the
            seam, <code>CapabilityGate</code>, and keeps the engine a peer. Vant supplies the
            packet and the org shape, and a traveller is Vant&apos;s own object - a call carries a
            permission and an object, <code>tr/1</code> picks the frozen row of caps, and the lane
            chain decides the permission. Neither peer is required to run: a key and one call are
            enough.
          </p>
          <p className="lede">
            The auth story is pipestruct&apos;s too:{' '}
            <a href="https://docs.creadev.org/pipestruct/reference/auth-refresh">
              auth refresh and the levers
            </a>{' '}
            answers whether a refresh and a reacquisition can be paced without a second limiter in
            the bridge - a refresh throttle is a subject budget, one refresh at a time is an
            in-flight cap, and a credential that cannot be refreshed is a refusal, not a deferral.
          </p>
        </div>
      </section>

      <section className="section">
        <div className="wrap">
          <p className="eyebrow">the door</p>
          <h2>A Vant install serves the same calls at /bridges</h2>
          <p className="lede">
            List the roster, read one lane, send into it, or start an agent in it, over HTTP with
            Vant&apos;s own authentication. A start is admitted by the capability gate and then by
            the spawn floor below it, so a refusal names the grant that is missing instead of
            failing halfway through.
          </p>
          <div className="cta-row">
            <a className="btn btn-ghost" href={docs('/vant-integration/')}>Vant integration</a>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="wrap">
          <p className="eyebrow">the honest part</p>
          <h2>1.0.1 is what npm serves, and it is the good build</h2>
          <p className="lede">
            1.0.1 carries no source maps, and its root export answers{' '}
            <code>require(&apos;bridgestruct&apos;)</code> as well as <code>import</code>. 1.0.0
            shipped 38 source maps and an <code>exports</code> map with no <code>require</code>{' '}
            condition; a published version is immutable, so it could not be re-verified or re-cut.
            The fix is <a href="https://github.com/dhaupin/bridgestruct/pull/39">#39</a> - no maps,
            and a <code>require</code> condition beside <code>import</code> - and 1.0.1 is the
            version that carries it. The ladder refuses both defects before the upload now, so the
            next cut cannot repeat it.
          </p>
          <div className="cta-row">
            <a className="btn btn-ghost" href={docs('/#the-build-to-use')}>
              What is verified, and what is not
            </a>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="wrap">
          <p className="eyebrow">today</p>
          <h2>OpenHands and Vant are real. Two slots are declared.</h2>
          <p className="lede">
            OpenHands Cloud is implemented and tested, and Vant is implemented in-process, where
            its sandbox is the authority. Freebuff and Kilo Cloud are declared slots: no
            capability, no endpoint, a clear refusal. A slot becomes an adapter the day its API
            contract is verified, and not before.
          </p>
          <div className="cta-row">
            <a className="btn btn-ghost" href={docs('/adapters/')}>Adapters</a>
            <a className="btn btn-ghost" href={docs('/connectors/')}>Connectors</a>
            <a className="btn btn-ghost" href={docs('/packages/')}>A monorepo&apos;s docs</a>
            <a className="btn btn-ghost" href={docs('/release-lanes/')}>Publish and release</a>
            <a className="btn btn-ghost" href={site.npm || site.repo}>npm</a>
          </div>
        </div>
      </section>
    </>
  )
}
