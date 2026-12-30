/**
 * pages/Terms.jsx - the site's terms.
 */
import { Link } from 'react-router-dom'
import usePageMeta from '../hooks/usePageMeta.js'
import site, { routeMeta } from '../site.js'

export default function Terms() {
  const meta = routeMeta('/terms')
  usePageMeta({
    path: '/terms',
    title: meta.title,
    description: meta.description,
  })
  return (
    <section className="section" style={{ paddingTop: 56 }}>
      <div className="wrap legal">
        <h1>Terms</h1>
        <p>
          bridgestruct is open source software published under the MIT licence. You may use it,
          modify it and redistribute it under those terms.
        </p>
        <p>
          The software is provided as is, without warranty of any kind. It sends requests to
          services you hold accounts on, under keys you supply, and those services have their own
          terms. Nothing here grants you a right to use them.
        </p>
        <p>
          This site is documentation. It has no account, no service and no uptime promise.
        </p>
        <p>
          Questions about these terms: open an issue at{' '}
          <a href={site.repo}>{site.repo}</a>.
        </p>
        <p style={{ marginTop: 26 }}>
          <Link to="/" className="btn btn-ghost">Back home</Link>
        </p>
      </div>
    </section>
  )
}
