import {
  breakdown, CAUSE_LABEL, eyeSummary, hourly, longestStreak, LOW_BLINK_RATE, RANGES, selectRange, streaks, totals, worstWindow,
  type RangeId,
} from './insights.ts';
import { badSeconds, MINUTE_MS, type MinuteRec } from './minutes.ts';
import type { CheckId } from './types.ts';

/** Thresholds behind every statement in the report. */
export const RULES = {
  minTrackedMin: 20,
  minAssessedMin: 10,
  adviceBelowGoodPct: 90,
  minBadMin: 5,
  causeMinMin: 3,
  causeMinShare: 15,
  blinkMinObservedMin: 5,
  lowBlinkAvg: 10,
  lowBlinkUnderShare: 30,
  longSittingMin: 60,
  dropPoints: 15,
  dropMinSideMin: 20,
  lateStreakMin: 90,
  lateWindowMin: 60,
  lateMinEarlyMin: 15,
  lateMinLateMin: 30,
  latePoints: 15,
  maxIssues: 3,
};

export const DISCLAIMER =
  'This is general ergonomic guidance based on what your camera could measure. It is not a medical diagnosis. If you have pain, numbness or tingling, see a physiotherapist or doctor.';

export interface Finding {
  id: string;
  title: string;
  /** The numbers behind the statement. */
  evidence: string;
  why: string;
  actions: string[];
  /** The single most useful step, as one sentence. */
  first: string;
  /** Fraction of tracked time affected, used to rank issues. */
  score: number;
}

export interface Report {
  range: RangeId;
  enough: boolean;
  headline: string;
  /** The single most useful step, as one sentence. */
  action: string;
  detail: string;
  issues: Finding[];
  patterns: Finding[];
  disclaimer: string;
}

export interface Group {
  id: string;
  ids: CheckId[];
  title: string;
  why: string;
  first: string;
  actions: string[];
}

export const GROUPS: Group[] = [
  {
    id: 'forward', ids: ['forward'], title: 'Forward head',
    why: 'A head held ahead of your shoulders makes the neck and upper back muscles work harder, and they tire sooner.',
    first: 'Sit back so your back touches the chair and tuck your chin a few times every hour.',
    actions: [
      'Do chin tucks: slide your chin straight back, hold 5 seconds, repeat 10 times, a few times a day.',
      'Raise the screen so the top of it is at eye level.',
      'Sit back so your back touches the chair, with the screen about an arm\'s length away.',
    ],
  },
  {
    id: 'pitch', ids: ['pitch'], title: 'Head down',
    why: 'Looking down for long stretches keeps the neck bent forward, which loads the back of the neck.',
    first: 'Raise your screen so the top of it is at eye level.',
    actions: [
      'Raise the laptop on a stand or a stack of books and use a separate keyboard.',
      'With an external screen, put the top edge at eye level.',
      'Keep what you read most in the upper half of the screen.',
    ],
  },
  {
    id: 'slouch', ids: ['slouch'], title: 'Slouch',
    why: 'Sinking into the chair rounds the lower back and pulls the head forward, so the back muscles stop sharing the load.',
    first: 'Slide your hips to the back of the seat and put a small cushion behind your lower back.',
    actions: [
      'Add lumbar support: a rolled towel or a chair with a lower back curve.',
      'Put both feet flat on the floor.',
      'Slide your hips all the way back in the seat.',
    ],
  },
  {
    id: 'shrug', ids: ['shrug'], title: 'Shoulders raised',
    why: 'Raised shoulders keep the neck and shoulder muscles switched on, and that builds tension over the day.',
    first: 'Breathe out and let your shoulders drop each time you notice them creeping up.',
    actions: [
      'Breathe out and let your shoulders drop; check them every time you notice the alert.',
      'Lower the desk or chair, or set the armrests, so your elbows rest at about 90 degrees without lifting your shoulders.',
      'Do shoulder rolls, backwards 10 times, every 30 minutes.',
    ],
  },
  {
    id: 'asymmetry', ids: ['tilt', 'lean', 'shoulderTilt'], title: 'Tilt or lean to one side',
    why: 'Holding the head or body to one side loads one side of the neck and back more than the other.',
    first: 'Centre your screen and keyboard right in front of you.',
    actions: [
      'Centre the screen and keyboard in front of you.',
      'Check the mouse position: close to your body and at keyboard height, so you do not reach or lean to use it.',
      'Keep items you use often within reach on both sides.',
    ],
  },
  {
    id: 'close', ids: ['close'], title: 'Sitting too close',
    why: 'Sitting close to the screen makes you lean in, and it strains the eyes.',
    first: "Sit about an arm's length from the screen.",
    actions: [
      'Sit about an arm\'s length from the screen.',
      'Increase the text size or zoom instead of moving closer.',
    ],
  },
];

const LOW_BLINK = {
  id: 'blink',
  title: 'Low blink rate',
  why: 'People blink less when they stare at a screen, and that dries the eyes and tires them.',
  first: 'Every 20 minutes, look at something far away for 20 seconds and blink fully a few times.',
  actions: [
    'Blink deliberately and fully a few times each time you notice it.',
    'Follow 20-20-20: every 20 minutes, look at something about 6 m away for 20 seconds.',
    'Check the room: dry air or a fan blowing at your face dries the eyes, and a screen much brighter or darker than the room strains them.',
  ],
};

const LONG_SITTING = {
  id: 'sitting',
  title: 'Long unbroken sitting',
  why: 'Staying in one position for a long time stiffens the back and hips and slows circulation.',
  first: 'Stand up and walk for 2 minutes every 45 minutes.',
  actions: ['Walk for 2 minutes every 45 minutes.', 'Stand up for calls or when you read.'],
};

const r0 = (n: number) => Math.round(n);

export function fmtDur(seconds: number): string {
  const m = seconds / 60;
  if (m < 1) return 'under 1 min';
  const total = r0(m);
  if (total < 120) return `${total} min`;
  const h = Math.floor(total / 60);
  const rem = total % 60;
  return rem ? `${h} h ${rem} min` : `${h} h`;
}

export function fmtClock(ms: number): string {
  const d = new Date(ms);
  const h = d.getHours();
  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

const hourText = (h: number) => `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}`;

const rangeLong = (r: RangeId) => RANGES.find((x) => x.id === r)!.long;

function postureFindings(recs: MinuteRec[], tot: ReturnType<typeof totals>): Finding[] {
  const badMin = tot.badS / 60;
  if ((tot.goodPct ?? 100) >= RULES.adviceBelowGoodPct || badMin < RULES.minBadMin) return [];
  const out: Finding[] = [];
  for (const g of GROUPS) {
    const sec = g.ids.reduce((n, id) => n + tot.byCause[id], 0);
    const min = sec / 60;
    const share = (sec / tot.badS) * 100;
    if (min < RULES.causeMinMin || share < RULES.causeMinShare) continue;
    const w = worstWindow(recs, g.ids);
    const parts = g.ids.length > 1 ? ` (${g.ids.filter((id) => tot.byCause[id] > 0).map((id) => `${CAUSE_LABEL[id].toLowerCase()} ${fmtDur(tot.byCause[id])}`).join(', ')})` : '';
    out.push({
      id: g.id,
      title: g.title,
      evidence: `${g.title} was ${r0(share)}% of your bad-posture time (${fmtDur(sec)} of ${fmtDur(tot.badS)})${parts}${w ? `, mostly ${w.label}` : ''}.`,
      why: g.why,
      first: g.first,
      actions: g.actions,
      score: sec / tot.assessedS,
    });
  }
  return out;
}

function eyeFinding(recs: MinuteRec[]): Finding | null {
  const e = eyeSummary(recs);
  if (e.avgRate === null || e.observedMin < RULES.blinkMinObservedMin) return null;
  const low = e.avgRate < RULES.lowBlinkAvg || (e.underShare ?? 0) >= RULES.lowBlinkUnderShare;
  if (!low) return null;
  const twenty = e.twentyDone + e.twentySkipped > 0 ? ` The 20-20-20 break was done ${e.twentyDone} time${e.twentyDone === 1 ? '' : 's'} and missed ${e.twentySkipped}.` : '';
  const under = e.underShare === null ? '' : `, and ${r0(e.underShare)}% of the time was under ${LOW_BLINK_RATE} blinks per minute`;
  return {
    id: LOW_BLINK.id,
    title: LOW_BLINK.title,
    evidence: `Your average blink rate was ${e.avgRate.toFixed(1)} per minute over ${fmtDur(e.observedMin * 60)}${under}.${twenty}`,
    why: LOW_BLINK.why,
    first: LOW_BLINK.first,
    actions: LOW_BLINK.actions,
    score: Math.max((e.underShare ?? 0) / 100, 1 - e.avgRate / 15),
  };
}

function sittingFinding(recs: MinuteRec[], trackedS: number, breaks: number): Finding | null {
  const s = longestStreak(recs);
  if (!s || s.minutes < RULES.longSittingMin) return null;
  return {
    id: LONG_SITTING.id,
    title: LONG_SITTING.title,
    evidence: `Your longest unbroken sitting stretch was ${fmtDur(s.minutes * 60)}, from ${fmtClock(s.start)} to ${fmtClock(s.end + MINUTE_MS)}. You took ${breaks} break${breaks === 1 ? '' : 's'} of 2 minutes or more in ${fmtDur(trackedS)} tracked.`,
    why: LONG_SITTING.why,
    first: LONG_SITTING.first,
    actions: LONG_SITTING.actions,
    score: Math.min(1, (s.minutes * 60) / Math.max(trackedS, 1)) * 0.6,
  };
}

const pctOf = (good: number, bad: number) => (good + bad > 0 ? r0((good / (good + bad)) * 100) : null);

function dropPattern(recs: MinuteRec[]): Finding | null {
  const h = hourly(recs);
  let best: { split: number; before: number; after: number; drop: number } | null = null;
  for (let split = 1; split < 24; split++) {
    const sum = (a: number[], from: number, to: number) => a.slice(from, to).reduce((x, y) => x + y, 0);
    const gb = sum(h.goodS, 0, split), bb = sum(h.badS, 0, split);
    const ga = sum(h.goodS, split, 24), ba = sum(h.badS, split, 24);
    if ((gb + bb) / 60 < RULES.dropMinSideMin || (ga + ba) / 60 < RULES.dropMinSideMin) continue;
    const before = pctOf(gb, bb)!;
    const after = pctOf(ga, ba)!;
    if (before - after >= RULES.dropPoints && (!best || before - after > best.drop)) best = { split, before, after, drop: before - after };
  }
  if (!best) return null;
  return {
    id: 'drop',
    title: `Your posture drops after ${hourText(best.split)}`,
    evidence: `Posture was ${best.before}% good before ${hourText(best.split)} and ${best.after}% good after it, a drop of ${best.drop} points.`,
    why: 'Posture often slips as the day goes on and muscles tire.',
    first: `Take a short break and reset your posture before ${hourText(best.split)}.`,
    actions: ['Schedule a short break and a posture reset before that time.', 'Do shoulder rolls and a few chin tucks when you come back.'],
    score: best.drop / 100,
  };
}

function lateStreakPattern(recs: MinuteRec[]): Finding | null {
  const long = streaks(recs).filter((s) => s.minutes >= RULES.lateStreakMin);
  if (!long.length) return null;
  let eg = 0, eb = 0, lg = 0, lb = 0;
  for (const s of long) {
    const lateFrom = s.end - (RULES.lateWindowMin - 1) * MINUTE_MS;
    for (const r of s.recs) {
      if (r.t >= lateFrom) {
        lg += r.good;
        lb += badSeconds(r);
      } else {
        eg += r.good;
        eb += badSeconds(r);
      }
    }
  }
  if ((eg + eb) / 60 < RULES.lateMinEarlyMin || (lg + lb) / 60 < RULES.lateMinLateMin) return null;
  const early = pctOf(eg, eb)!;
  const late = pctOf(lg, lb)!;
  if (early - late < RULES.latePoints) return null;
  return {
    id: 'late-streak',
    title: 'Posture slips late in long sitting stretches',
    evidence: `In ${long.length} sitting stretch${long.length === 1 ? '' : 'es'} of ${RULES.lateStreakMin} minutes or more, posture was ${late}% good in the last hour and ${early}% good before that.`,
    why: 'The longer you sit without moving, the harder it is to hold a good position.',
    first: 'Stand and walk for 2 minutes every 45 minutes, before your posture slips.',
    actions: ['Break up long stretches: stand and walk for 2 minutes every 45 minutes, before posture slips.'],
    score: (early - late) / 100,
  };
}

export function buildReport(all: MinuteRec[], range: RangeId, now: number): Report {
  const recs = selectRange(all, range, now);
  const tot = totals(recs);
  const trackedMin = tot.trackedS / 60;
  const assessedMin = tot.assessedS / 60;
  if (trackedMin < RULES.minTrackedMin || assessedMin < RULES.minAssessedMin) {
    return {
      range, enough: false, issues: [], patterns: [], disclaimer: DISCLAIMER,
      headline: 'Not enough data yet to give advice.',
      action: 'Keep the camera on while you work and check again in a while.',
      detail: `Only ${fmtDur(tot.trackedS)} tracked ${rangeLong(range)}, and ${fmtDur(tot.assessedS)} of it could be judged. At least ${RULES.minTrackedMin} min tracked and ${RULES.minAssessedMin} min judged are needed. Keep the camera on while you work and check again later.`,
    };
  }
  const byScore = (a: Finding, b: Finding) => b.score - a.score;
  const other = [eyeFinding(recs), sittingFinding(recs, tot.trackedS, tot.breaks)].filter((f): f is Finding => !!f);
  const issues = [...postureFindings(recs, tot).sort(byScore), ...other.sort(byScore)].slice(0, RULES.maxIssues);
  const patterns = [dropPattern(recs), lateStreakPattern(recs)].filter((f): f is Finding => !!f);
  const pct = tot.goodPct as number;
  const headline = `Your posture was good ${pct}% of the time ${rangeLong(range)} (${fmtDur(tot.trackedS)} tracked).`;
  let detail: string;
  if (issues.length) detail = `Main finding: ${issues[0].title.toLowerCase()}. ${issues[0].evidence}`;
  else if (pct < RULES.adviceBelowGoodPct && tot.badS > 0) {
    const top = breakdown(recs)[0];
    detail = `No single cause stood out. The largest was ${top.label.toLowerCase()} at ${r0(top.share)}% of your bad-posture time (${fmtDur(top.seconds)}).`;
  } else detail = `Nothing stood out: posture was at or above ${RULES.adviceBelowGoodPct}% good, and eyes and sitting were within the limits used here.`;
  const action = issues[0]?.first ?? patterns[0]?.first ?? 'Nothing needs changing. Keep taking short breaks.';
  return { range, enough: true, headline, action, detail, issues, patterns, disclaimer: DISCLAIMER };
}

export function reportText(r: Report): string {
  const lines = ['Posture report', '', r.headline, `Do this first: ${r.action}`, r.detail];
  if (r.enough) {
    r.issues.forEach((f, i) => {
      lines.push('', `${i + 1}. ${f.title}`, `Numbers: ${f.evidence}`, `Why it matters: ${f.why}`, 'What to do:', ...f.actions.map((a) => `- ${a}`));
    });
    if (r.patterns.length) {
      lines.push('', 'Patterns');
      for (const p of r.patterns) lines.push(`- ${p.title}. ${p.evidence} ${p.actions[0]}`);
    }
  }
  lines.push('', r.disclaimer);
  return lines.join('\n');
}
