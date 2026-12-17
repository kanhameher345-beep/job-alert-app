import { useEffect, useMemo, useState } from 'react'
import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_ANON_KEY
const supabase = url && key ? createClient(url, key) : null

const TABS = [
  { key: 'all', label: 'All' },
  { key: 'engineering', label: 'Engineering' },
  { key: 'graduate', label: 'Graduate' },
  { key: 'teaching', label: 'Teaching / Yoga' },
]
const LEVELS = ['all', 'easy', 'medium', 'hard']
const SECTION_LABEL = { engineering: 'Engineering', graduate: 'Graduate', teaching: 'Teaching / Yoga' }

function added(iso) {
  const d = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000)
  if (d <= 0) return 'Added today'
  if (d === 1) return 'Added yesterday'
  return `Added ${d} days ago`
}

function lastDate(d) {
  if (!d) return 'Last date: check notice'
  const text = new Date(d + 'T00:00:00').toLocaleDateString('en-IN', {
    day: 'numeric', month: 'short', year: 'numeric',
  })
  return `Last date: ${text}`
}

export default function App() {
  const [jobs, setJobs] = useState([])
  const [status, setStatus] = useState('loading') // loading | ready | error | setup
  const [tab, setTab] = useState('all')
  const [level, setLevel] = useState('all')

  useEffect(() => {
    if (!supabase) {
      setStatus('setup')
      return
    }
    let cancelled = false
    supabase
      .from('jobs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(500)
      .then(({ data, error }) => {
        if (cancelled) return
        if (error) {
          console.error(error)
          setStatus('error')
          return
        }
        setJobs(data)
        setStatus('ready')
      })
    return () => { cancelled = true }
  }, [])

  // hide jobs whose last date has passed; if no last date is known, hide after 30 days
  const open = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10)
    const oldest = Date.now() - 30 * 86400000
    return jobs.filter((j) =>
      j.last_date ? j.last_date >= today : new Date(j.created_at).getTime() > oldest,
    )
  }, [jobs])

  const counts = useMemo(() => {
    const c = { all: open.length, engineering: 0, graduate: 0, teaching: 0 }
    open.forEach((j) => { c[j.section] += 1 })
    return c
  }, [open])

  const shown = open.filter(
    (j) => (tab === 'all' || j.section === tab) && (level === 'all' || j.difficulty === level),
  )

  if (status === 'setup') {
    return (
      <div className="app">
        <h1>Job Alerts</h1>
        <p className="note">
          Supabase keys are missing. Create the file <b>app/.env.local</b> with VITE_SUPABASE_URL and
          VITE_SUPABASE_ANON_KEY, then restart <b>npm run dev</b>.
        </p>
      </div>
    )
  }

  return (
    <div className="app">
      <h1>Job Alerts</h1>

      <div className="row" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            className={'chip' + (tab === t.key ? ' on' : '')}
            onClick={() => setTab(t.key)}
          >
            {t.label} ({counts[t.key]})
          </button>
        ))}
      </div>

      <div className="row small">
        {LEVELS.map((l) => (
          <button
            key={l}
            className={'chip' + (level === l ? ' on' : '')}
            onClick={() => setLevel(l)}
          >
            {l === 'all' ? 'Any difficulty' : l[0].toUpperCase() + l.slice(1)}
          </button>
        ))}
      </div>

      {status === 'loading' && <p className="note">Loading jobs…</p>}
      {status === 'error' && (
        <p className="note">Could not load jobs. Check the keys in .env.local and the Supabase grants.</p>
      )}
      {status === 'ready' && shown.length === 0 && <p className="note">No jobs in this view.</p>}

      {shown.map((j) => (
        <article className="job" key={j.id}>
          <h2>{j.title}</h2>
          <div className="meta">
            <span className={'badge ' + j.section}>{SECTION_LABEL[j.section]}</span>
            {j.difficulty && <span className={'badge ' + j.difficulty}>{j.difficulty}</span>}
            {j.vacancies && <span className="badge plain">{j.vacancies} posts</span>}
          </div>
          <p className="dates">
            {lastDate(j.last_date)} · {added(j.created_at)}
          </p>
          <a className="open" href={j.source_url} target="_blank" rel="noreferrer">
            Open notice
          </a>
        </article>
      ))}
    </div>
  )
}
