// Offline self-test of the rule layer using short stand-ins for your sample emails.
import { readFile } from 'node:fs/promises';
import { classifyByRules } from '../src/classifier.js';
import { p } from '../src/paths.js';

const cfg = JSON.parse(await readFile(p('config', 'semester.json'), 'utf8'));

const cases = [
  { name: 'Registrar closure notice',
    email: { from: "'Office of the Registrar' via BRACU Current Student <bracu-student@g.bracu.ac.bd>", subject: 'University closed on 3 December',
             body: 'The university will remain closed on that day, except for essential operations, and no classes will take place.' },
    expect: 'urgent' },
  { name: 'Transport suspension (noisy sender, urgent word)',
    email: { from: 'BRACU Announcement (No-Reply) <announcement@g.bracu.ac.bd>', subject: "Temporary Suspension of Student's Transport Services",
             body: 'Student transport services will remain suspended tomorrow, Wednesday.' },
    expect: 'ask' },
  { name: 'Slack @channel exam announcement',
    email: { from: 'Slack <notification@slack.com>', subject: 'Abu Ibrahim Iqra [AIB] has mentioned everyone in #announcements-and-resources',
             body: '@channel CSE220 midterm exam on Sunday. Syllabus: linked list, hash table, stack, queue.' },
    expect: 'ask', fallback: 'important' },
  { name: 'Classroom lecture slides (material)',
    email: { from: 'Mr Hasan (Classroom) <no-reply@classroom.google.com>', subject: 'New material: "Linear Independence"', body: 'New material posted in MAT 216.' },
    expect: 'ask', fallback: 'ignore' },
  { name: 'Classroom announcement (slides or team sheet, Gemini decides)',
    email: { from: 'Mr Alam (Classroom) <no-reply@classroom.google.com>', subject: 'New announcement: "Dear Students, Please find the attached..."', body: 'Please fill in the team member names in the sheet.' },
    expect: 'ask', fallback: 'important' },
  { name: 'Classroom makeup class schedule',
    email: { from: 'Mr Hasan (Classroom) <no-reply@classroom.google.com>', subject: 'New announcement: "Makeup Class Schedule"', body: 'Makeup class on Sunday 7:45 PM via Zoom.' },
    expect: 'urgent' },
  { name: 'Registrar scholarship (important, not urgent)',
    email: { from: "'Office of the Registrar' via BRACU Current Student <bracu-student@g.bracu.ac.bd>", subject: 'Scholarship Opportunity: Chinese Government Scholarship 2027-2028',
             body: 'Applications are now open. Please apply through the portal.' },
    expect: 'ask', fallback: 'important' },
  { name: 'Registrar exam schedule (urgent)',
    email: { from: "'Office of the Registrar' via BRACU Current Student <bracu-student@g.bracu.ac.bd>", subject: 'Midterm Exam Schedule: Fall 2026', body: 'Please see the Fall 2026 midterm exam schedule.' },
    expect: 'urgent' },
  { name: 'Slack new sign-in alert (system mail)',
    email: { from: 'Slack <no-reply@slack.com>', subject: 'Slack account sign in from a new device', body: 'A new sign-in to your Slack account was detected.' },
    expect: 'ignore' },
  { name: 'Slack mention found by subject only',
    email: { from: 'Someone <no-reply@example.org>', subject: 'Teacher has mentioned you in #general', body: 'Please see the notice.' },
    expect: 'ask', fallback: 'important' },
  { name: 'Event invitation (TRIPS talk)',
    email: { from: 'BRACU Announcement (No-Reply) <announcement@g.bracu.ac.bd>', subject: 'Invitation: Spotlight Conversation on the TRIPS Agreement',
             body: 'We are delighted to invite you to a Spotlight Conversation. Date: Thursday, 10 December. Registration link below.' },
    expect: 'ignore' },
  { name: 'Wellbeing workshop',
    email: { from: 'BRACU Announcement (No-Reply) <announcement@g.bracu.ac.bd>', subject: 'Colors of the Self: Paint, Connect & Reflect',
             body: 'Join our mindful journey. Register by 5 December. Light refreshments will be served.' },
    expect: 'ignore' },
  { name: 'Guest speaker session',
    email: { from: 'BRACU Announcement (No-Reply) <announcement@g.bracu.ac.bd>', subject: 'BU201 Guest Speaker Series',
             body: 'An interactive session with the CEO of an AgriTech partner. Venue: 09G-31T.' },
    expect: 'ignore' },
  { name: 'Blood request forwarded on CSE list',
    email: { from: "'Annajiat Rasel' via CSE <bracu-cse@g.bracu.ac.bd>", subject: 'Fwd: Emergency A+ blood needed',
             body: 'Urgent emergency: A+ blood needed tonight. Please contact the number above.' },
    expect: 'ignore' },
  { name: 'Competition forwarded on CSE list',
    email: { from: "'Annajiat Rasel' via CSE <bracu-cse@g.bracu.ac.bd>", subject: 'Fwd: ILC 2026 second edition',
             body: 'Students can submit solutions by 17 January 2027. First round is free.' },
    expect: 'ignore' },
  { name: 'Classroom new assignment',
    email: { from: 'Dr Rahman (Google Classroom) <no-reply@classroom.google.com>', subject: 'New assignment: "Problem Set 3"', body: 'Due Sunday.' },
    expect: 'ask', fallback: 'important' },
  { name: 'Faculty writing directly',
    email: { from: 'Dr Karim <karim@bracu.ac.bd>', subject: 'Meeting tomorrow', body: 'Please come to my room at 3pm.' },
    expect: 'ask' },
  { name: 'Phishing-style outsider',
    email: { from: 'Support <alerts@random-site.xyz>', subject: 'Your account is suspended', body: 'Click here to restore access.' },
    expect: 'ignore' },
];

let failed = 0;
for (const c of cases) {
  const r = classifyByRules(c.email, cfg);
  const ok = r.level === c.expect && (!c.fallback || r.fallback === c.fallback);
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${c.name}  ->  ${r.level}${r.fallback ? ` (fallback ${r.fallback})` : ''}  [${r.reason}]`);
}
console.log(failed ? `\n${failed} test(s) failed` : '\nAll rule tests passed');
process.exit(failed ? 1 : 0);
