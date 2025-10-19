function scrapeAndBuildIcsInPage(tz, includeExams, includeAsync) {
  try {
    const text = el => (el?.textContent || '').trim();
    const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));

    qsa('button').filter(b => /meeting information/i.test(b.textContent)).forEach(b => {
      try { b.click(); } catch (_) {}
    });

    const wdIdx = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

    const parseDays = s => {
      if (!s) return [];
      let t = s.replace(/\s+/g, '').replace(/Tue?/gi, 'T').replace(/Thu/gi, 'Th').replace(/Sat/gi, 'Sa').replace(/Sun/gi, 'Su');
      const out = [];
      for (let i = 0; i < t.length;) {
        const two = t.slice(i, i + 2).toLowerCase();
        if (two === 'th') { out.push('TH'); i += 2; continue; }
        if (two === 'sa') { out.push('SA'); i += 2; continue; }
        if (two === 'su') { out.push('SU'); i += 2; continue; }
        const ch = t[i++].toUpperCase();
        if (ch === 'M') out.push('MO');
        else if (ch === 'T') out.push('TU');
        else if (ch === 'W') out.push('WE');
        else if (ch === 'F') out.push('FR');
        else if (ch === 'R') out.push('TH');
        else if (ch === 'S') out.push('SA');
      }
      return Array.from(new Set(out));
    };

    const parseTimeRange = s => {
      const m = String(s || '').match(/(\d{1,2}:\d{2}\s*[AP]M)\s*[-–]\s*(\d{1,2}:\d{2}\s*[AP]M)/i);
      if (!m) return null;
      const to24 = x => {
        const mm = x.toUpperCase().match(/(\d{1,2}):(\d{2})\s*(AM|PM)/);
        let h = +mm[1], mi = +mm[2]; const ap = mm[3];
        if (ap === 'PM' && h !== 12) h += 12;
        if (ap === 'AM' && h === 12) h = 0;
        return [h, mi];
      };
      const [h1, m1] = to24(m[1]);
      const [h2, m2] = to24(m[2]);
      return { start: { h: h1, m: m1 }, end: { h: h2, m: m2 } };
    };

    const parseDateRange = s => {
      const [a, b] = String(s || '').split(/[-–]/).map(x => x && x.trim());
      if (!a || !b) return { start: null, end: null };
      const start = new Date(a), end = new Date(b);
      return { start, end };
    };

    const nextOnOrAfter = (d, weekday) => {
      const res = new Date(d.getFullYear(), d.getMonth(), d.getDate());
      const diff = (weekday - res.getDay() + 7) % 7;
      res.setDate(res.getDate() + diff);
      return res;
    };

    const pad = n => (n < 10 ? '0' + n : '' + n);
    const fmtDate = dt => dt.getFullYear() + pad(dt.getMonth() + 1) + pad(dt.getDate());
    const fmtTime = dt => pad(dt.getHours()) + pad(dt.getMinutes()) + '00';
    const fmtLocal = dt => fmtDate(dt) + 'T' + fmtTime(dt);
    const buildVTZ = tzid => `BEGIN:VTIMEZONE\nTZID:${tzid}\nX-LIC-LOCATION:${tzid}\nEND:VTIMEZONE`;

    const parseCourseIdentity = courseStr => {
      let m = courseStr.match(/\b([A-Z]{2,5})\*(\d{3,4})\*([A-Z0-9]{2,5})\b/);
      if (!m) m = courseStr.match(/\b([A-Z]{2,5})\s+(\d{3,4})\s+([A-Z0-9]{2,5})\b/);
      const subject = m?.[1] || '';
      const catalog = m?.[2] || '';
      const section = m?.[3] || '';
      const titleMatch = courseStr.match(/:\s*(.+)$/);
      const title = titleMatch ? titleMatch[1].trim() : '';
      return { subject, catalog, section, title };
    };

    const summarize = (id, component) => {
      if (!id.subject || !id.catalog) return null;
      const sec = id.section ? id.section : '';
      const compSec = component ? (sec ? ` (${component} ${sec})` : ` (${component})`) : (sec ? ` (${sec})` : '');
      return id.title ? `${id.subject} ${id.catalog}${compSec} — ${id.title}` : `${id.subject} ${id.catalog}${compSec}`;
    };

    const stableUid = (id, dtstart, location, extra) => {
      const seed = [
        id.subject || '', id.catalog || '', id.section || '',
        dtstart?.toISOString?.() || String(dtstart || ''),
        location || '', extra || ''
      ].join('|');
      const b64 = btoa(unescape(encodeURIComponent(seed))).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
      return b64.slice(0, 48) + '@uog-ics';
    };

    const rows = [];
    qsa('button.meeting-info-toggle-container').forEach(btn => {
      const ariaLabel = btn.getAttribute('aria-label') || '';
      const id = parseCourseIdentity(ariaLabel);
      if (!id.subject || !id.catalog) return;

      const meetingContainer = btn.nextElementSibling;
      if (!meetingContainer) return;

      qsa('.meeting-information', meetingContainer).forEach(meetingDiv => {
        const timeDiv = meetingDiv.querySelector('[aria-label="Meeting Time"]');
        const datesDiv = meetingDiv.querySelector('[aria-label="Meeting Dates"]');
        const locationDiv = meetingDiv.querySelector('[aria-label="Meeting Location"]');

        if (!timeDiv || !datesDiv || !locationDiv) return;

        const dayStr = timeDiv.children[1]?.textContent?.trim() || '';
        const timeStr = timeDiv.children[2]?.textContent?.trim() || '';
        const dateStr = datesDiv.children[1]?.textContent?.trim() || '';
        
        const locSpans = Array.from(locationDiv.querySelectorAll('span'));
        const roomStr = locSpans[2]?.textContent?.trim() || '';
        const methodStr = locSpans[3]?.textContent?.trim().replace(/[()]/g, '') || '';

        rows.push({ id, dayStr, timeStr, dateStr, roomStr, methodStr });
      });
    });

    if (!rows.length) return { error: 'No meetings parsed from the page.' };

    const specSet = new Map();
    const pushSpec = spec => {
      const key = [
        spec.summary, spec.location || '',
        spec.days?.join(',') || '',
        spec.dtstart?.toISOString() || '',
        spec.dtend?.toISOString() || '',
        spec.rrule || '', spec.allDay ? '1' : '0'
      ].join('|');
      if (!specSet.has(key)) specSet.set(key, spec);
    };

    for (const r of rows) {
      const location = r.roomStr || 'Guelph';
      const isExam = /EXAM/i.test(r.methodStr);

      const dr = parseDateRange(r.dateStr);
      if (!dr.start || !dr.end) continue;

      if (isExam) {
        if (!includeExams) continue;
        const tr = parseTimeRange(r.timeStr);
        if (!tr) continue;
        const start = new Date(dr.start);
        start.setHours(tr.start.h, tr.start.m, 0, 0);
        const end = new Date(dr.start);
        end.setHours(tr.end.h, tr.end.m, 0, 0);

        const summary = summarize(r.id, 'EXAM');
        if (!summary) continue;

        pushSpec({
          id: r.id, component: 'EXAM', summary, location,
          dtstart: start, dtend: end, rrule: null, allDay: false
        });
        continue;
      }

      const tr = /TBD/i.test(r.timeStr) ? null : parseTimeRange(r.timeStr);
      if (!tr) {
        if (!includeAsync) continue;
        const summary = summarize(r.id, r.methodStr || 'ASYNC');
        if (!summary) continue;

        pushSpec({
          id: r.id, component: r.methodStr || 'ASYNC', summary,
          location: location || 'Online',
          dtstart: new Date(dr.start), dtend: new Date(dr.end),
          rrule: null, allDay: true
        });
        continue;
      }

      const days = parseDays(r.dayStr);
      const until = new Date(dr.end);
      until.setHours(23, 59, 59, 0);
      const untilZ = until.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';

      const summaryBase = summarize(r.id, r.methodStr || '') || 'Course';
      const used = new Set();
      const dayList = days.length ? days : [Object.keys(wdIdx)[dr.start.getDay()]];

      for (const d of dayList) {
        if (used.has(d)) continue;
        used.add(d);
        const first = nextOnOrAfter(dr.start, wdIdx[d]);
        const start = new Date(first);
        start.setHours(tr.start.h, tr.start.m, 0, 0);
        const end = new Date(first);
        end.setHours(tr.end.h, tr.end.m, 0, 0);

        pushSpec({
          id: r.id, component: r.methodStr || '', summary: summaryBase, location,
          dtstart: start, dtend: end,
          rrule: `FREQ=WEEKLY;BYDAY=${d};UNTIL=${untilZ}`,
          allDay: false, days: [d]
        });
      }
    }

    const specs = Array.from(specSet.values());
    if (!specs.length) return { error: 'Parsed, but nothing to export after dedupe.' };

    const tzid = tz || 'America/Toronto';
    const nowUtc = new Date().toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
    const lines = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//uofg-ics//EN', 'CALSCALE:GREGORIAN',
      `X-WR-TIMEZONE:${tzid}`, buildVTZ(tzid)
    ];

    for (const ev of specs) {
      lines.push('BEGIN:VEVENT');
      const uidStr = stableUid(ev.id, ev.dtstart, ev.location, ev.rrule || '');
      lines.push(`UID:${uidStr}`);
      lines.push(`DTSTAMP:${nowUtc}`);
      if (ev.allDay) {
        const d1 = new Date(ev.dtstart.getFullYear(), ev.dtstart.getMonth(), ev.dtstart.getDate());
        const d2 = new Date(ev.dtend.getFullYear(), ev.dtend.getMonth(), ev.dtend.getDate() + 1);
        lines.push(`DTSTART;VALUE=DATE:${fmtDate(d1)}`);
        lines.push(`DTEND;VALUE=DATE:${fmtDate(d2)}`);
      } else {
        lines.push(`DTSTART;TZID=${tzid}:${fmtLocal(ev.dtstart)}`);
        lines.push(`DTEND;TZID=${tzid}:${fmtLocal(ev.dtend)}`);
      }
      if (ev.rrule) lines.push(`RRULE:${ev.rrule}`);
      lines.push(`SUMMARY:${ev.summary.replace(/[,;]/g, ' ')}`);
      if (ev.location) lines.push(`LOCATION:${ev.location.replace(/[,;\n]/g, ' ')}`);
      lines.push('END:VEVENT');
    }

    lines.push('END:VCALENDAR');
    return { ics: lines.join('\r\n') };
  } catch (e) {
    return { error: e.message || String(e) };
  }
}

function createExportButton() {
  if (document.getElementById('uofg-ics-export-btn')) return;
  
  const button = document.createElement('button');
  button.id = 'uofg-ics-export-btn';
  button.textContent = '📅 Export to Calendar';
  button.style.cssText = `
    position: fixed;
    bottom: 20px;
    right: 20px;
    z-index: 10000;
    padding: 12px 20px;
    background: #0066cc;
    color: white;
    border: none;
    border-radius: 8px;
    font-size: 14px;
    font-weight: bold;
    cursor: pointer;
    box-shadow: 0 4px 6px rgba(0,0,0,0.3);
    transition: all 0.3s ease;
  `;
  
  button.onmouseover = () => {
    button.style.background = '#0052a3';
    button.style.transform = 'scale(1.05)';
  };
  
  button.onmouseout = () => {
    button.style.background = '#0066cc';
    button.style.transform = 'scale(1)';
  };
  
  button.onclick = () => {
    button.textContent = '⏳ Generating...';
    button.disabled = true;
    
    try {
      const result = scrapeAndBuildIcsInPage('America/Toronto', true, true);
      
      if (result.error) {
        button.textContent = '❌ Error';
        console.error('Export error:', result.error);
        setTimeout(() => {
          button.textContent = '📅 Export to Calendar';
          button.disabled = false;
        }, 2000);
        return;
      }
      
      const blob = new Blob([result.ics], { type: 'text/calendar' });
      const url = URL.createObjectURL(blob);
      
      const a = document.createElement('a');
      a.href = url;
      a.download = 'uofg-schedule.ics';
      a.click();
      
      button.textContent = '✅ Downloaded!';
      setTimeout(() => {
        button.textContent = '📅 Export to Calendar';
        button.disabled = false;
      }, 2000);
    } catch (error) {
      button.textContent = '❌ Error';
      console.error('Export error:', error);
      setTimeout(() => {
        button.textContent = '📅 Export to Calendar';
        button.disabled = false;
      }, 2000);
    }
  };
  
  document.body.appendChild(button);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', createExportButton);
} else {
  createExportButton();
}