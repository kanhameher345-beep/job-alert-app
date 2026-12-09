// Job collector: runs hourly on GitHub Actions and saves new jobs to Supabase.
const Parser = require('rss-parser');
const { createClient } = require('@supabase/supabase-js');

// Google News search feeds are always fresh. when:14d keeps only the last 2 weeks.
const gnews = (q) =>
  `https://news.google.com/rss/search?q=${encodeURIComponent(q + ' when:14d')}&hl=en-IN&gl=IN&ceid=IN:en`;

// Add more sources here. A job site feed is usually site.com/feed
const SOURCES = [
  { name: 'News: engineering', google: true,
    url: gnews('"engineer trainee" OR "junior engineer" OR "graduate engineer" recruitment 2026 notification') },
  { name: 'News: graduate', google: true,
    url: gnews('SSC OR UPSC OR IBPS OR RRB recruitment 2026 notification apply online graduate') },
  { name: 'News: Odisha', google: true,
    url: gnews('OSSC OR OPSC OR OSSSC OR OPTCL OR GRIDCO recruitment 2026 notification') },
  { name: 'News: teaching/yoga', google: true,
    url: gnews('yoga teacher OR "yoga instructor" OR "yoga trainer" OR "yoga therapist" recruitment vacancy 2026') },
  // job site feed to test (not verified, a failure here is harmless)
  { name: 'FreeJobAlert', url: 'https://www.freejobalert.com/feed/' },
];

const MAX_AGE_DAYS = 30; // ignore posts older than this

// words are matched ignoring case, abbr must match exactly (so "je" in a normal word does not count)
const RULES = {
  teaching: {
    words: /yoga|teacher|instructor/i,
    abbr: /\b(TGT|PGT|PRT|TET|CTET)\b/,
  },
  engineering: {
    words: /engineer|b\.?\s?tech|electrical|powergrid|optcl|gridco|tpcodl|nhpc|sjvn|ntpc|bhel|isro|drdo/i,
    abbr: /\b(JE|AE|AEE|GATE)\b/,
  },
  graduate: {
    words: /graduate|any degree|civil services|upsc|ossc|opsc|osssc|ibps|bank|clerk|probationary officer|management trainee|specialist officer|grade a/i,
    abbr: /\b(CGL|SSC|SBI|PO|RRB|RBI|NABARD|SEBI|LIC|SIDBI)\b/,
  },
};

// low-level jobs, and results/admit cards/schedules, are noise for a job alert
const EXCLUDE =
  /\b(10th|12th|8th|matric|ITI|group[- ]?d|constable|peon|driver|helper|anganwadi|MTS|result|admit card|answer key|cut[- ]?off|hall ticket|merit list|scorecard|schedule|calendar|time ?table|date sheet|pyqs?|previous year|syllabus|exam date|application status|city intimation|exam city|salary|strategy)\b/i;

function classify(title) {
  if (EXCLUDE.test(title)) return null;
  if (/RRB NTPC/i.test(title)) return 'graduate';
  for (const section of ['teaching', 'engineering', 'graduate']) {
    const r = RULES[section];
    if (r.words.test(title) || r.abbr.test(title)) return section;
  }
  return null;
}

// rough guess, change as you like
function difficulty(title) {
  if (/upsc|civil services|\b(IES|ESE|GATE|CGL|PO)\b|isro/i.test(title)) return 'hard';
  if (/apprentice|clerk|attendant|peon/i.test(title)) return 'easy';
  return 'medium';
}

const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const monthNum = (s) => MON.indexOf(s.slice(0, 3).toLowerCase()) + 1;
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const KEY = '\\b(?:last date[^0-9]{0,40}|closing date|last day|deadline|apply online by|apply by|apply till|apply until|till|until|before|by)';
const SEP = '[\\s:\\-–]*(?:on\\s+)?';

function toIso(y, m, d) {
  y = +y; m = +m; d = +d;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null; // not a real date
  return t.toISOString().slice(0, 10);
}

// finds a closing date like "last date 30/11/2026", "apply online by November 25" or "till 5 Dec 2026"
// if no year is written, ref (the post date) decides the year
function extractLastDate(text, ref = new Date()) {
  let m = text.match(/last date[^0-9]{0,40}(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/i);
  if (m) return toIso(m[3], m[2], m[1]);

  const dayFirst = new RegExp(KEY + SEP + '(\\d{1,2})(?:st|nd|rd|th)?\\s+' + MONTH + '\\b(?:[,\\s]+(\\d{4}))?', 'i');
  const monthFirst = new RegExp(KEY + SEP + MONTH + '\\s+(\\d{1,2})(?!\\d)(?:st|nd|rd|th)?(?:[,\\s]+(\\d{4}))?', 'i');
  let day, mon, year;
  if ((m = text.match(dayFirst))) { day = m[1]; mon = m[2]; year = m[3]; }
  else if ((m = text.match(monthFirst))) { mon = m[1]; day = m[2]; year = m[3]; }
  else return null;

  const month = monthNum(mon);
  if (!year) {
    year = ref.getFullYear();
    if (Date.UTC(year, month - 1, +day) < ref.getTime() - 60 * 86400000) year += 1; // long past, so it means next year
  }
  return toIso(year, month, day);
}

function extractVacancies(text) {
  const m = text.match(/([\d,]+)\s*(?:posts|vacancies|vacancy)/i);
  return m ? parseInt(m[1].replace(/,/g, ''), 10) : null;
}

async function main() {
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_KEY');
  }
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const parser = new Parser({
    timeout: 20000,
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; JobAlertBot/1.0)' },
  });

  const today = new Date().toISOString().slice(0, 10);
  const cutoff = Date.now() - MAX_AGE_DAYS * 86400000;
  const rows = new Map(); // keyed by url so the same job is not added twice
  let failed = 0;

  for (const src of SOURCES) {
    try {
      const feed = await parser.parseURL(src.url);
      let kept = 0, tooOld = 0, noMatch = 0, closed = 0;
      const sample = [];
      const newest = feed.items.map((i) => i.isoDate || '').sort().pop() || 'unknown';
      for (const item of feed.items) {
        const url = item.link;
        let title = (item.title || '').trim();
        if (src.google) title = title.replace(/\s+-\s+[^-]+$/, ''); // drop " - Publisher"
        if (!url || !title) continue;

        const published = item.isoDate ? Date.parse(item.isoDate) : Date.now();
        if (published < cutoff) { tooOld++; continue; }

        const section = classify(title);
        if (!section) {
          noMatch++;
          if (sample.length < 3) sample.push(title);
          continue;
        }

        const body = item.contentSnippet || '';
        const lastDate = extractLastDate(`${title}. ${body}`, new Date(published));
        if (lastDate && lastDate < today) { closed++; continue; } // already closed

        rows.set(url, {
          title,
          section,
          last_date: lastDate,
          vacancies: extractVacancies(`${title}. ${body}`),
          difficulty: difficulty(title),
          source_url: url,
        });
        kept++;
      }
      console.log(`${src.name}: ${feed.items.length} posts read, ${kept} matched`);
      console.log(`  newest post: ${newest} | too old: ${tooOld} | no section: ${noMatch} | closed: ${closed}`);
      sample.forEach((t) => console.log(`  skipped: ${t}`));
    } catch (err) {
      failed++;
      console.error(`${src.name}: failed (${err.message})`);
    }
  }

  if (failed === SOURCES.length) throw new Error('All sources failed');

  const list = [...rows.values()];
  if (!list.length) {
    console.log('Nothing matched this run.');
    return;
  }

  // ignoreDuplicates: jobs already saved are skipped, and only new rows come back
  const { data, error } = await supabase
    .from('jobs')
    .upsert(list, { onConflict: 'source_url', ignoreDuplicates: true })
    .select();
  if (error) throw error;

  console.log(`${data.length} new jobs saved`);
  for (const j of data) console.log(`NEW [${j.section}] ${j.title}`);
  // Step 4 will send the phone notification from here
}

module.exports = { classify, difficulty, extractLastDate, extractVacancies };

if (require.main === module) {
  main().then(() => process.exit(0)).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
