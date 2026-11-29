/**
 * "Report this" beside an error the site did not expect (Reed's ask,
 * 2026-11-29). The rule for which errors qualify, the label and the low-
 * profile look are the site's own (assets/js/bug-link.js, `.ob-report` in
 * theme.css), so a link in the widget and one in a page are one thing.
 *
 * A click asks index.jsx's bug-report host to open the form with the error
 * filled in (the `lb:bug-report` event), so this needs no import from
 * index.jsx. The form has its own root, which a crash elsewhere in the
 * widget does not take down.
 *
 * The inline styles are the belt to theme.css's braces: the widget runs
 * without Tailwind's preflight, and a bare <button> otherwise wears the
 * browser's chrome on a page that did not load theme.css.
 */
import { isReportable, REPORT_LABEL } from '../../../assets/js/bug-link.js'

const BELT = {
  appearance: 'none', background: 'none', border: 0, padding: 0,
  color: 'inherit', fontFamily: 'inherit', cursor: 'pointer', textDecoration: 'underline',
}

export function openReport(message, where = '') {
  try { window.dispatchEvent(new CustomEvent('lb:bug-report', { detail: { message: String(message ?? ''), where } })) } catch {}
}

export default function ReportLink({ message, where = '' }) {
  if (!isReportable(message)) return null
  return (
    <button type="button" className="ob-report" style={BELT} onClick={() => openReport(message, where)}>
      {REPORT_LABEL}
    </button>
  )
}
