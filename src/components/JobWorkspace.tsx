import { useEffect, useMemo, useState } from 'react';
import {
  addJobNote,
  decideApproval,
  deleteBrief,
  generateQuote,
  saveEstimate,
  sendQuote,
  updateCrm,
} from '../api';
import { copyText, formatWhen } from '../format';
import { PRECALL_PREFIX } from '../../shared/intake';
import { STAGE_LABEL, STAGES, type CrmStage } from '../../shared/crm';
import { MODES } from '../../shared/modes';
import {
  blankLine,
  catalogChoices,
  centsToInput,
  customerSms,
  formatRange,
  formatUsd,
  hundredthsToInput,
  inputToCents,
  inputToHundredths,
  priceQuote,
  rateCardFor,
  type QuoteLineInput,
} from '../../shared/pricing';
import { URGENCY_LABEL, type VisualBrief } from '../../shared/types';

type Tab = 'overview' | 'media' | 'scope' | 'estimate';

export function JobWorkspace({
  job,
  businessName,
  onClose,
  onChange,
}: {
  job: VisualBrief;
  businessName: string;
  onClose: () => void;
  onChange: (job: VisualBrief) => void;
}) {
  const [tab, setTab] = useState<Tab>('overview');
  const [lines, setLines] = useState<QuoteLineInput[]>(job.quote?.lines ?? []);
  const [taxRateBps, setTaxRateBps] = useState(job.quote?.taxRateBps ?? rateCardFor(job.mode).taxRateBps);
  const [credit, setCredit] = useState(job.quote?.creditDiagnosticFee ?? true);
  const [approver, setApprover] = useState(job.quote?.approverName || '');
  const [reason, setReason] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const [address, setAddress] = useState(job.address);
  const [tech, setTech] = useState(job.assignedTech);
  const [schedule, setSchedule] = useState(toLocalInput(job.scheduledAt));
  const [notes, setNotes] = useState(job.internalNotes);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [quoteUrl, setQuoteUrl] = useState('');

  useEffect(() => {
    setLines(job.quote?.lines ?? []);
    setTaxRateBps(job.quote?.taxRateBps ?? rateCardFor(job.mode).taxRateBps);
    setCredit(job.quote?.creditDiagnosticFee ?? true);
    setAddress(job.address);
    setTech(job.assignedTech);
    setSchedule(toLocalInput(job.scheduledAt));
    setNotes(job.internalNotes);
  }, [job]);

  const card = rateCardFor(job.mode);
  const priced = useMemo(() => priceQuote(lines, card, { taxRateBps, creditDiagnosticFee: credit }), [lines, card, taxRateBps, credit]);
  const approved = job.quote?.approvalStatus === 'approved';
  const sms = job.quote ? customerSms(job.quote.customer.smsSummary, priced.grandLowCents, priced.grandHighCents) : '';

  async function run(action: () => Promise<VisualBrief | void>) {
    setBusy(true);
    setError('');
    try {
      const next = await action();
      if (next) onChange(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not save.');
    } finally {
      setBusy(false);
    }
  }

  function patchLine(id: string, patch: Partial<QuoteLineInput>) {
    setLines((prev) => prev.map((line) => (line.id === id ? { ...line, ...patch } : line)));
  }

  return (
    <div className="workspace-back" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <aside className="workspace" data-testid="ticket" role="dialog" aria-label="Job record">
        <div className="row">
          <p className="kicker">{MODES[job.mode].label}</p>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Close
          </button>
        </div>
        <h2 className="serif">{job.customerName || 'Name not given'}</h2>
        <p>{job.headline}</p>
        <div className="row tight">
          <span className={`badge badge-${job.urgency}`} data-testid="urgency">
            {URGENCY_LABEL[job.urgency]}
          </span>
          <span className={`badge pill-${job.stage}`}>{STAGE_LABEL[job.stage]}</span>
          {job.quote && <span className="badge badge-mode">{job.quote.approvalStatus}</span>}
        </div>
        <div className="tabs" role="tablist">
          {(
            [
              ['overview', 'Overview'],
              ['media', 'Call media'],
              ['scope', 'Scope of work'],
              ['estimate', 'Estimate'],
            ] as const
          ).map(([id, label]) => (
            <button type="button" key={id} className="chip" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>
        {error && <p className="error-banner">{error}</p>}

        {tab === 'overview' && (
          <div>
            <p className="who">
              {job.customerPhone ? <a href={`tel:${job.customerPhone}`}>{job.customerPhone}</a> : <span>No phone</span>}
              <span>{formatWhen(job.createdAt)}</span>
            </p>
            <dl className="fields contact-card" data-testid="customer-contact">
              <div>
                <dt>Phone</dt>
                <dd>{job.customerPhone ? <a href={`tel:${job.customerPhone}`}>{job.customerPhone}</a> : 'Not given'}</dd>
              </div>
              <div>
                <dt>Email</dt>
                <dd>
                  {job.fields['Pre-call: Email'] ? (
                    <a data-testid="customer-email" href={`mailto:${job.fields['Pre-call: Email']}`}>{job.fields['Pre-call: Email']}</a>
                  ) : (
                    'Not given'
                  )}
                </dd>
              </div>
              <div>
                <dt>Access notes</dt>
                <dd data-testid="access-notes">{job.fields['Pre-call: Access notes'] || 'None'}</dd>
              </div>
            </dl>
            <label className="field">
              <span>Address</span>
              <input value={address} onChange={(event) => setAddress(event.target.value)} />
            </label>
            <label className="field">
              <span>Assigned tech</span>
              <input value={tech} onChange={(event) => setTech(event.target.value)} />
            </label>
            <label className="field">
              <span>Scheduled</span>
              <input type="datetime-local" value={schedule} onChange={(event) => setSchedule(event.target.value)} />
            </label>
            <label className="field">
              <span>Stage</span>
              <select
                value={job.stage}
                onChange={(event) => void run(() => updateCrm(job.id, { stage: event.target.value as CrmStage }))}
              >
                {STAGES.map((stage) => (
                  <option key={stage} value={stage}>
                    {STAGE_LABEL[stage]}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() =>
                void run(() =>
                  updateCrm(job.id, {
                    address,
                    assignedTech: tech,
                    scheduledAt: schedule ? new Date(schedule).getTime() : null,
                    internalNotes: notes,
                  }),
                )
              }
            >
              Save record
            </button>
            {Object.keys(job.fields).some((key) => key.startsWith(PRECALL_PREFIX)) && (
              <section className="precall" data-testid="precall">
                <h3>{job.mode === 'hvac' ? 'Homeowner survey' : 'Pre-call form'}</h3>
                <dl className="fields">
                  {Object.entries(job.fields)
                    .filter(([key]) => key.startsWith(PRECALL_PREFIX))
                    .map(([key, value]) => (
                      <div key={key}>
                        <dt>{key.slice(PRECALL_PREFIX.length)}</dt>
                        <dd>{value}</dd>
                      </div>
                    ))}
                </dl>
              </section>
            )}
            <label className="field">
              <span>Internal notes</span>
              <textarea value={notes} onChange={(event) => setNotes(event.target.value)} />
            </label>
            <label className="field">
              <span>Add a timeline note</span>
              <span className="inline-field">
                <input value={note} onChange={(event) => setNote(event.target.value)} />
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={busy || !note.trim()}
                  onClick={() =>
                    void run(async () => {
                      const next = await addJobNote(job.id, note, approver || 'Lead tech');
                      setNote('');
                      return next;
                    })
                  }
                >
                  Add
                </button>
              </span>
            </label>
            <h3>Activity</h3>
            <ol className="timeline">
              {job.activity.map((item) => (
                <li key={item.id}>
                  <span>
                    {formatWhen(item.at)} · {item.actor}
                  </span>
                  {item.message}
                </li>
              ))}
            </ol>
            <div className="row">
              {confirmDelete ? (
                <>
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() =>
                      void run(async () => {
                        await deleteBrief(job.id);
                        onClose();
                      })
                    }
                  >
                    Confirm remove
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={() => setConfirmDelete(false)}>
                    Keep
                  </button>
                </>
              ) : (
                <button type="button" className="btn btn-ghost" onClick={() => setConfirmDelete(true)}>
                  Remove this job
                </button>
              )}
            </div>
          </div>
        )}

        {tab === 'media' && (
          <div>
            {job.safetyAlerts.length > 0 && (
              <div className="error-banner">
                {job.safetyAlerts.map((alert) => (
                  <p key={alert}>{alert}</p>
                ))}
              </div>
            )}
            {job.hasRecording ? (
              <video className="album-video" controls playsInline preload="metadata" src={job.recordingUrl} data-testid="album-video" />
            ) : (
              <p className="fine">No walkthrough video was saved for this job.</p>
            )}
            <h3>Keyframe timeline</h3>
            <ol className="keyframe-timeline" data-testid="keyframe-timeline">
              {[...job.snapshots]
                .sort((a, b) => (a.capturedAt ?? job.createdAt) - (b.capturedAt ?? job.createdAt) || a.index - b.index)
                .map((shot) => (
                  <li key={shot.index}>
                    <a href={shot.url}>
                      <img src={shot.url} alt={shot.label} />
                    </a>
                    <span>{shot.label}</span>
                    <time>{formatWhen(shot.capturedAt ?? job.createdAt)}</time>
                  </li>
                ))}
            </ol>
            <div className="film">
              {job.snapshots.map((shot) => (
                <a key={shot.index} href={shot.url} target="_blank" rel="noreferrer">
                  <img src={shot.url} alt={shot.label} />
                  <span>{shot.label}</span>
                </a>
              ))}
            </div>
            {job.snapshots.length === 0 && <p className="fine">No still frames were saved.</p>}
            <h3>Transcript</h3>
            <ol className="transcript">
              {job.transcript.map((line, index) => (
                <li key={`${line.at}-${index}`} className={line.role}>
                  <span>{line.role === 'assistant' ? 'Assistant' : 'Caller'}</span>
                  {line.text}
                </li>
              ))}
            </ol>
          </div>
        )}

        {tab === 'scope' && (
          <div>
            {!job.quote && <p className="fine">Generate an estimate to write the technician sheet.</p>}
            {job.quote && (
              <article className="scope-sheet">
                <p className="kicker">Scope of work and tech job sheet</p>
                <h3 className="serif">
                  {job.customerName} · {job.address || 'Address not on file'}
                </h3>
                <p>{job.quote.scope.urgencyNote}</p>
                {job.quote.evidence && job.quote.evidence.length > 0 && (
                  <>
                    <h3>Tied to the call</h3>
                    <ul>
                      {job.quote.evidence.map((item) => (
                        <li key={item.code}>
                          {item.code}
                          {item.snapshotLabel ? ` · ${item.snapshotLabel}` : ''}
                          {item.transcript ? ` — ${item.transcript}` : ''}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                <h3>Job summary</h3>
                <ul>
                  {job.quote.scope.jobSummary.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
                <h3>Diagnosis</h3>
                <table className="estimate-table">
                  <thead>
                    <tr>
                      <th>Cause</th>
                      <th>Confidence</th>
                      <th>Evidence</th>
                    </tr>
                  </thead>
                  <tbody>
                    {job.quote.scope.diagnoses.map((item) => (
                      <tr key={item.cause}>
                        <td>{item.primary ? `Primary: ${item.cause}` : item.cause}</td>
                        <td>{item.confidence}%</td>
                        <td>{item.evidence}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p>{job.quote.scope.remarks}</p>
                <h3>Safety and lockout</h3>
                <ul>
                  {job.quote.scope.safetyNotes.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
                <h3>Truck load</h3>
                <ul>
                  {job.quote.scope.truckLoad.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
                <h3>Procedure</h3>
                <ol>
                  {job.quote.scope.procedure.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ol>
                <h3>Exclusions</h3>
                <ul>
                  {job.quote.scope.exclusions.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
                <h3>Permits</h3>
                <ul>
                  {job.quote.scope.permitNotes.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
                <h3>Confirm before dispatch</h3>
                <ul>
                  {job.quote.scope.confirmQuestions.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
                <p>
                  <strong>{job.quote.scope.onSiteVerification}</strong>
                </p>
                <button type="button" className="btn btn-ghost" onClick={() => window.print()}>
                  Print tech sheet
                </button>
              </article>
            )}
          </div>
        )}

        {tab === 'estimate' && (
          <div>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void run(() => generateQuote(job.id))}>
              {job.quote ? 'Regenerate estimate' : 'Generate estimate'}
            </button>
            {job.quote && (
              <>
                <p className="fine">
                  Drafted by {job.quote.source === 'openai' ? job.quote.model : 'the trade rate card'}. Totals are calculated in code.
                  {job.quote.approvalStatus === 'rejected' && ` Revision: ${job.quote.rejectionReason}`}
                </p>
                <div className="table-wrap">
                  <table className="estimate-table">
                    <thead>
                      <tr>
                        <th>Item</th>
                        <th>Qty</th>
                        <th>Unit low</th>
                        <th>Unit high</th>
                        <th>Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {priced.lines.map((line) => (
                        <tr key={line.id}>
                          <td>
                            <input value={line.description} onChange={(event) => patchLine(line.id, { description: event.target.value })} />
                            <select
                              value={line.code}
                              onChange={(event) => {
                                const choice = catalogChoices(card).find((item) => item.code === event.target.value);
                                patchLine(line.id, {
                                  code: event.target.value,
                                  kind: choice?.kind ?? line.kind,
                                  priceSource: 'card',
                                  creditsTowardRepair: choice?.kind === 'diagnostic',
                                });
                              }}
                            >
                              {catalogChoices(card).map((choice) => (
                                <option key={choice.code} value={choice.code}>
                                  {choice.code}
                                </option>
                              ))}
                            </select>
                            <div className="checks">
                              <label className="check">
                                <input
                                  type="checkbox"
                                  checked={line.scenario === 'contingent'}
                                  onChange={(event) => patchLine(line.id, { scenario: event.target.checked ? 'contingent' : 'base' })}
                                />
                                If needed
                              </label>
                              <label className="check">
                                <input type="checkbox" checked={line.taxable} onChange={(event) => patchLine(line.id, { taxable: event.target.checked })} />
                                Taxable
                              </label>
                              <label className="check">
                                <input
                                  type="checkbox"
                                  checked={line.creditsTowardRepair}
                                  onChange={(event) => patchLine(line.id, { creditsTowardRepair: event.target.checked })}
                                />
                                Diagnostic credit
                              </label>
                            </div>
                            <input
                              placeholder="Internal note"
                              value={line.notes}
                              onChange={(event) => patchLine(line.id, { notes: event.target.value })}
                            />
                          </td>
                          <td>
                            <input
                              value={hundredthsToInput(line.qtyHundredths)}
                              inputMode="decimal"
                              onChange={(event) => patchLine(line.id, { qtyHundredths: inputToHundredths(event.target.value) })}
                            />
                          </td>
                          <td>
                            <input
                              value={centsToInput(line.unitLowCents)}
                              inputMode="decimal"
                              onChange={(event) =>
                                patchLine(line.id, { priceSource: 'override', unitLowCents: inputToCents(event.target.value), unitHighCents: line.unitHighCents })
                              }
                            />
                          </td>
                          <td>
                            <input
                              value={centsToInput(line.unitHighCents)}
                              inputMode="decimal"
                              onChange={(event) =>
                                patchLine(line.id, { priceSource: 'override', unitLowCents: line.unitLowCents, unitHighCents: inputToCents(event.target.value) })
                              }
                            />
                          </td>
                          <td className="money">
                            {formatRange(line.lowCents, line.highCents)}
                            <button type="button" className="btn btn-ghost" onClick={() => setLines((prev) => prev.filter((item) => item.id !== line.id))}>
                              Remove
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <button type="button" className="btn btn-ghost" onClick={() => setLines((prev) => [...prev, blankLine(card)])}>
                  Add line
                </button>
                <label className="check">
                  <input type="checkbox" checked={credit} onChange={(event) => setCredit(event.target.checked)} />
                  Credit the diagnostic fee toward an approved repair
                </label>
                <label className="field">
                  <span>Tax percent</span>
                  <input value={hundredthsToInput(taxRateBps)} inputMode="decimal" onChange={(event) => setTaxRateBps(inputToHundredths(event.target.value))} />
                </label>
                <div className="totals">
                  <div>
                    <span>Low total</span>
                    <strong className="money">{formatUsd(priced.grandLowCents)}</strong>
                  </div>
                  <div>
                    <span>High total</span>
                    <strong className="money">{formatUsd(priced.grandHighCents)}</strong>
                  </div>
                  <div>
                    <span>Tax low / high</span>
                    <span className="money">
                      {formatUsd(priced.taxLowCents)} / {formatUsd(priced.taxHighCents)}
                    </span>
                  </div>
                  <div>
                    <span>Diagnostic credit</span>
                    <span className="money">{formatUsd(priced.creditLowCents)}</span>
                  </div>
                  <div>
                    <span>If they decline the repair</span>
                    <span className="money">{formatUsd(priced.declineCents)}</span>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => void run(() => saveEstimate(job.id, { lineItems: lines, taxRateBps, creditDiagnosticFee: credit }))}
                >
                  Save line items
                </button>
                {job.quote.overMax && (
                  <p className="safety-banner" data-testid="over-max">Over your own maximum</p>
                )}
                <label className="field">
                  <span>Approver</span>
                  <input value={approver} placeholder="Lead tech name" onChange={(event) => setApprover(event.target.value)} />
                </label>
                <div className="row">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const saved = await saveEstimate(job.id, { lineItems: lines, taxRateBps, creditDiagnosticFee: credit });
                        return decideApproval(saved.id, { action: 'approve', approverName: approver });
                      })
                    }
                  >
                    Approve estimate
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={() => setRejecting((value) => !value)}>
                    Reject / request revision
                  </button>
                </div>
                {rejecting && (
                  <label className="field">
                    <span>Reason</span>
                    <span className="inline-field">
                      <input value={reason} onChange={(event) => setReason(event.target.value)} />
                      <button
                        type="button"
                        className="btn btn-danger"
                        disabled={busy}
                        onClick={() => void run(() => decideApproval(job.id, { action: 'reject', approverName: approver, reason }))}
                      >
                        Send back
                      </button>
                    </span>
                  </label>
                )}
                {approved ? (
                  <article className="customer-preview">
                    <p className="kicker">Customer estimate</p>
                    <div className="sms-box">
                      <p>{sms}</p>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() =>
                          void copyText(sms).then((ok) => {
                            if (ok) {
                              setCopied(true);
                              window.setTimeout(() => setCopied(false), 1600);
                            }
                          })
                        }
                      >
                        {copied ? 'Copied' : 'Copy SMS'}
                      </button>
                    </div>
                    <p>{job.quote.customer.greeting}</p>
                    <p>{job.quote.customer.whatWeSaw}</p>
                    <h3>What we think is wrong</h3>
                    <ul>
                      {job.quote.customer.whatsWrong.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                    <table className="estimate-table">
                      <tbody>
                        {priced.lines.map((line) => (
                          <tr key={line.id}>
                            <td>
                              {line.description}
                              {line.creditsTowardRepair ? ' (credited toward the repair)' : ''}
                              {line.scenario === 'contingent' ? ' — only if needed' : ''}
                            </td>
                            <td className="money">{formatRange(line.lowCents, line.highCents)}</td>
                          </tr>
                        ))}
                        <tr>
                          <td>Low total, tax included</td>
                          <td className="money">{formatUsd(priced.grandLowCents)}</td>
                        </tr>
                        <tr>
                          <td>High total, tax included</td>
                          <td className="money">{formatUsd(priced.grandHighCents)}</td>
                        </tr>
                      </tbody>
                    </table>
                    <p>The diagnostic fee is credited toward an approved repair and is not added a second time. If the repair is declined, the amount due is {formatUsd(priced.declineCents)}.</p>
                    <h3>Included</h3>
                    <ul>
                      {job.quote.customer.included.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                    <h3>Not included</h3>
                    <ul>
                      {job.quote.customer.notIncluded.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                    <h3>What could change the price</h3>
                    <ul>
                      {job.quote.customer.priceChangers.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                    <p>
                      <strong>Arrival.</strong> {job.quote.customer.arrivalWindow}
                    </p>
                    <h3>Tonight</h3>
                    <ul>
                      {job.quote.customer.safetyTips.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                    <p>
                      <strong>{job.quote.customer.approveCta}</strong>
                    </p>
                    <p className="fine">
                      Approved by {job.quote.approverName}
                      {job.quote.approvedAt ? ` · ${formatWhen(job.quote.approvedAt)}` : ''}. {businessName}
                    </p>
                    <div className="send-quote" data-testid="send-quote">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            const sent = await sendQuote(job.id);
                            setQuoteUrl(sent.url);
                            return sent.brief;
                          })
                        }
                      >
                        Send Quote
                      </button>
                      {(quoteUrl || job.shareToken) && (
                        <div className="row">
                          <a className="btn btn-ghost" href={`sms:${job.customerPhone}?&body=${encodeURIComponent(`${sms} ${quoteUrl || `${window.location.origin}/quote/${job.shareToken}`}`)}`}>
                            SMS
                          </a>
                          <a
                            className="btn btn-ghost"
                            href={`mailto:?subject=${encodeURIComponent(`${businessName} estimate`)}&body=${encodeURIComponent(`${job.quote.customer.whatWeSaw}\n\n${quoteUrl || `${window.location.origin}/quote/${job.shareToken}`}`)}`}
                          >
                            Email
                          </a>
                          <button
                            type="button"
                            className="btn btn-ghost"
                            onClick={() => void copyText(quoteUrl || `${window.location.origin}/quote/${job.shareToken}`).then(() => setCopied(true))}
                          >
                            {copied ? 'Copied' : 'Copy link'}
                          </button>
                        </div>
                      )}
                    </div>
                    <div className="row">
                      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void run(() => updateCrm(job.id, { stage: 'sent' }))}>
                        Mark sent
                      </button>
                      <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void run(() => updateCrm(job.id, { stage: 'accepted' }))}>
                        Customer accepted
                      </button>
                    </div>
                  </article>
                ) : (
                  <p className="locked">The customer preview, SMS, and send actions stay locked until a lead tech approves this estimate.</p>
                )}
              </>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}

function toLocalInput(ts: number | null): string {
  if (!ts) return '';
  const date = new Date(ts);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
