import { HVAC_CATEGORIES, answerFor, isGasConcern, questionsFor, type HvacDraft, type SurveyQuestion } from '../../shared/hvacSurvey';

const STEPS = ['Problem', 'Details', 'Your info'];

type Props = {
  draft: HvacDraft;
  step: number;
  tried: boolean;
  onChange: (draft: HvacDraft) => void;
  onStep: (step: number) => void;
};

export function HvacSurvey({ draft, step, tried, onChange, onStep }: Props) {
  const questions = questionsFor(draft.category);
  const gas = isGasConcern(draft);

  function setAnswer(question: SurveyQuestion, value: string) {
    if (question.id === 'symptom') {
      onChange({ ...draft, symptom: value });
      return;
    }
    if (question.id === 'duration') {
      onChange({ ...draft, duration: value });
      return;
    }
    onChange({ ...draft, answers: { ...draft.answers, [question.id]: value } });
  }

  return (
    <div className="hvac-survey" data-testid="hvac-survey">
      <ol className="survey-progress" aria-label="Survey progress">
        {STEPS.map((label, index) => (
          <li key={label} className={index === step ? 'on' : index < step ? 'done' : ''} aria-current={index === step ? 'step' : undefined}>
            <span>{index + 1}</span>
            {label}
          </li>
        ))}
      </ol>

      {step === 0 && (
        <fieldset className="survey-step">
          <legend>What do you need help with?</legend>
          <p className="fine">Pick the closest match. You can say you are not sure.</p>
          <div className="concern-grid" role="group" aria-label="What do you need help with" data-testid="hvac-concerns">
            {HVAC_CATEGORIES.map((item) => (
              <button
                key={item.id}
                type="button"
                className="concern-card"
                data-testid={`concern-${item.id}`}
                aria-pressed={draft.category === item.label}
                onClick={() => onChange({ ...draft, category: item.label, symptom: '', answers: { ...draft.answers, symptom: '' } })}
              >
                <strong>{item.label}</strong>
                <small>{item.hint}</small>
              </button>
            ))}
          </div>
          {tried && !draft.category && <p className="error-banner">Choose what is going on before the next step.</p>}
          <button type="button" className="btn btn-primary" data-testid="survey-next" disabled={!draft.category} onClick={() => onStep(1)}>
            Continue
          </button>
        </fieldset>
      )}

      {step === 1 && (
        <fieldset className="survey-step">
          <legend>A few details for the quote</legend>
          <p className="fine">Not sure is always a choice, and notes can stay blank. You will not get stuck on a technical question.</p>
          {gas && (
            <p className="safety-banner" data-testid="gas-banner">
              If you smell gas right now, leave the area and call your gas utility or emergency services before the video call. Do not look for the leak.
            </p>
          )}
          {questions.map((question) => {
            const value = answerFor(draft, question.id);
            const invalid = tried && question.required && !value.trim();
            if (question.kind === 'text') {
              return (
                <label key={question.id} className={`field${invalid ? ' invalid' : ''}`}>
                  <span>
                    {question.prompt} {!question.required && <em>optional</em>}
                  </span>
                  <textarea
                    data-testid={`intake-${question.id}`}
                    rows={2}
                    maxLength={240}
                    value={value}
                    placeholder={question.placeholder}
                    onChange={(event) => setAnswer(question, event.target.value)}
                  />
                </label>
              );
            }
            return (
              <div key={question.id} className={`field${invalid ? ' invalid' : ''}`}>
                <span>{question.prompt}</span>
                <div className="chips" role="group" aria-label={question.prompt} data-testid={`intake-${question.id}`}>
                  {question.options?.map((option) => (
                    <button key={option} type="button" className="chip" aria-pressed={value === option} onClick={() => setAnswer(question, option)}>
                      {option}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
          <div className="survey-nav">
            <button type="button" className="btn btn-ghost" data-testid="survey-back" onClick={() => onStep(0)}>
              Back
            </button>
            <button type="button" className="btn btn-primary" data-testid="survey-next" onClick={() => onStep(2)}>
              Continue
            </button>
          </div>
        </fieldset>
      )}

      {step === 2 && (
        <fieldset className="survey-step">
          <legend>Where should we reach you?</legend>
          <p className="fine">The technician uses this to find the equipment and send the quote. It is saved on the job before the call.</p>
          <label className={`field${tried && draft.contact.name.trim().length < 2 ? ' invalid' : ''}`}>
            <span>Full name</span>
            <input
              data-testid="customer-name"
              autoComplete="name"
              value={draft.contact.name}
              placeholder="First and last name"
              onChange={(event) => onChange({ ...draft, contact: { ...draft.contact, name: event.target.value } })}
            />
          </label>
          <label className={`field${tried && draft.contact.phone.replace(/\D/g, '').length < 10 ? ' invalid' : ''}`}>
            <span>Phone number</span>
            <input
              data-testid="customer-phone"
              inputMode="tel"
              autoComplete="tel"
              value={draft.contact.phone}
              placeholder="(716) 555-0134"
              onChange={(event) => onChange({ ...draft, contact: { ...draft.contact, phone: event.target.value } })}
            />
          </label>
          <label className={`field${tried && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.contact.email.trim()) ? ' invalid' : ''}`}>
            <span>Email</span>
            <input
              data-testid="customer-email"
              type="email"
              inputMode="email"
              autoComplete="email"
              value={draft.contact.email}
              placeholder="you@email.com"
              onChange={(event) => onChange({ ...draft, contact: { ...draft.contact, email: event.target.value } })}
            />
          </label>
          <label className={`field${tried && draft.contact.address.trim().length < 6 ? ' invalid' : ''}`}>
            <span>Street address</span>
            <input
              data-testid="customer-address"
              autoComplete="street-address"
              value={draft.contact.address}
              placeholder="123 Main St, city, state"
              onChange={(event) => onChange({ ...draft, contact: { ...draft.contact, address: event.target.value } })}
            />
          </label>
          <label className="field">
            <span>
              Unit or access notes <em>optional</em>
            </span>
            <input
              data-testid="customer-access"
              value={draft.contact.accessNotes}
              placeholder="Gate code, side door, pets, parking"
              maxLength={160}
              onChange={(event) => onChange({ ...draft, contact: { ...draft.contact, accessNotes: event.target.value } })}
            />
          </label>
          <button type="button" className="btn btn-ghost survey-back-inline" data-testid="survey-back" onClick={() => onStep(1)}>
            Back to the details
          </button>
        </fieldset>
      )}
    </div>
  );
}
