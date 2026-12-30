/**
 * pages/Privacy.jsx - what this site collects.
 */
import { Link } from 'react-router-dom'
import usePageMeta from '../hooks/usePageMeta.js'
import site, { routeMeta } from '../site.js'

export default function Privacy() {
  const meta = routeMeta('/privacy')
  usePageMeta({
    path: '/privacy',
    title: meta.title,
    description: meta.description,
  })
  return (
    <section className="section" style={{ paddingTop: 56 }}>
      <div className="wrap legal">
        <h1>Privacy</h1>
        <p>
          This site sets no cookies and runs no analytics. It loads no third-party script, font or
          tracker, and it asks for nothing you have to type in.
        </p>
        <p>
          The docs search index is built at deploy time and searched in your browser: the query
          never leaves the page.
        </p>
        <p>
          The static host serves the files and, like any host, may keep request logs with IP
          addresses for its own operation. That log belongs to the host, not to this project.
        </p>
        <p>
          The bridgestruct CLI keeps your keys on your machine, in your environment or in
          <code> keys.json</code>. It sends a key to the service that key belongs to, and to
          nothing else. The full contract is in the docs.
        </p>
        <p style={{ marginTop: 26 }}>
          <Link to="/" className="btn btn-ghost">Back home</Link>
        </p>
      </div>
    </section>
  )
}
