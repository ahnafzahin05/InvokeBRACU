// Cleans text before it is sent to Gemini or shown as a fallback summary.
// Removes links (some contain your email address), email addresses and BRACU student-ID
// greetings, so less personal data leaves your laptop.
export function cleanText(text = '') {
  return text
    .replace(/<?https?:\/\/[^\s>]+>?/gi, '')
    .replace(/<\s*>/g, '')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/\b\d{7,}_[^,\n]{2,60}?_S\d+\b/g, '[student]')
    .replace(/Notification settings/gi, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}
