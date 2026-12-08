// Rules-first classifier. No network and no dependencies, so it can be tested offline.
//
// Returns one of:
//   { level: 'urgent' | 'important' | 'ignore', reason }          rules are sure
//   { level: 'ask', fallback, floor, reason }                       Gemini decides
//      fallback = level used if Gemini is unavailable
//      floor    = 'important' means Gemini may raise the level but never drop it to "ignore"
//
// Note: rules trust the From header. That is fine for a personal alert tool, but a forged
// sender could trigger a false alert. It cannot make the bot do anything else.

export function parseFrom(raw = '') {
  const m = raw.match(/^([\s\S]*?)<([^>]+)>\s*$/);
  const name = (m ? m[1] : '').replace(/["']/g, '').trim();
  const addr = (m ? m[2] : raw).trim().toLowerCase();
  return { name, addr, domain: addr.split('@')[1] ?? '' };
}

const findPhrase = (text, list) => list.find((phrase) => text.includes(phrase.toLowerCase()));
const domainMatches = (domain, list) => list.some((d) => domain === d || domain.endsWith('.' + d));
const startsWithAny = (text, list) => list.some((s) => text.startsWith(s.toLowerCase()));
const isEmergencyAppeal = (t) => /\bblood\b/.test(t) && /(needed|required|requirement|donor|donate)/.test(t);

export function classifyByRules(email, cfg) {
  const from = parseFrom(email.from);
  const subject = (email.subject ?? '').toLowerCase();
  const text = `${subject}\n${(email.body ?? '').toLowerCase()}`;

  const urgentHit = findPhrase(text, cfg.urgentPhrases);
  const importantHit = findPhrase(text, cfg.importantPhrases);
  const fallback = urgentHit ? 'urgent' : importantHit ? 'important' : 'ignore';

  // 1. Slack. Only real mentions and DMs count; Slack system mail (sign-in alerts etc.) is ignored.
  const slackSubject = cfg.slack.subjectPatterns.some((s) => subject.includes(s.toLowerCase()));
  if (slackSubject) {
    return urgentHit
      ? { level: 'urgent', reason: `slack + "${urgentHit}"` }
      : { level: 'ask', fallback: 'important', floor: 'important', reason: 'slack mention' };
  }
  if (domainMatches(from.domain, cfg.slack.senderDomains)) {
    return { level: 'ignore', reason: 'slack system mail (not a mention)' };
  }

  // 2. Google Classroom
  if (domainMatches(from.domain, cfg.classroom.senderDomains)) {
    if (urgentHit) return { level: 'urgent', reason: `classroom + "${urgentHit}"` };
    if (startsWithAny(subject, cfg.classroom.materialSubjects)) {
      return { level: 'ask', fallback: 'ignore', reason: 'classroom material (lecture slides are usually ignored)' };
    }
    if (startsWithAny(subject, cfg.classroom.assignmentSubjects)) {
      return { level: 'ask', fallback: 'important', floor: 'important', reason: 'classroom assignment' };
    }
    return { level: 'ask', fallback: 'important', reason: 'classroom announcement' };
  }

  // 3. Registrar and other priority senders: always alert, Gemini decides urgent vs important
  const name = from.name.toLowerCase();
  if (cfg.priorityNames.some((n) => name.includes(n.toLowerCase()))) {
    return urgentHit
      ? { level: 'urgent', reason: `registrar + "${urgentHit}"` }
      : { level: 'ask', fallback: 'important', floor: 'important', reason: 'registrar' };
  }

  // 4. Known noisy senders: ignored unless something urgent shows up (then Gemini double-checks)
  if (cfg.noiseSenders.includes(from.addr)) {
    if (isEmergencyAppeal(text)) {
      return cfg.emergencyAppeals
        ? { level: 'important', reason: 'emergency appeal (enabled)' }
        : { level: 'ignore', reason: 'emergency appeal (muted)' };
    }
    return urgentHit
      ? { level: 'ask', fallback: 'urgent', reason: `noisy sender + "${urgentHit}"` }
      : { level: 'ignore', reason: 'noisy sender, nothing urgent' };
  }

  // 5. Faculty and staff writing directly
  if (cfg.trustedDomains.includes(from.domain)) {
    return { level: 'ask', fallback: urgentHit ? 'urgent' : 'important', floor: 'important', reason: 'direct mail from faculty/staff' };
  }

  // 6. Other BRACU senders, or anything that names one of your courses
  const courseRe = new RegExp(`\\b(${cfg.courses.join('|')})\\b`, 'i');
  if (from.domain.endsWith('bracu.ac.bd') || courseRe.test(text)) {
    return { level: 'ask', fallback, reason: 'bracu sender or course mentioned' };
  }

  // 7. Unknown outsiders: ignore (this also blocks phishing-style "account suspended" mail)
  return { level: 'ignore', reason: 'unknown sender' };
}
