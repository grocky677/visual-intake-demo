import { cleanBusinessName } from './clean';

/** The greeting the live agent speaks. The trade supplies the first camera step and its niche name. */
export function greetingFrom(businessName: string, first: string, niche: string, recordingOptOut = false): string {
  const name = cleanBusinessName(businessName);
  const notice = recordingOptOut
    ? 'Say that you are an AI assistant, that they chose not to save a recording, and you will only keep the photos they take. Offer a callback from a person.'
    : 'Say clearly that you are an AI assistant and that this call is recorded to prepare their estimate, then ask "is that OK?" before any recording starts.';
  return (
    'Greet the customer warmly right away in one short, natural sentence: say hi, introduce yourself as the visual intake assistant for ' +
    name +
    ", let them know you can see their camera and you're ready to help. " +
    notice +
    ' Then tell them the very first thing to do, which is to ' +
    first +
    '. Then add that there is no rush. Speak out loud now. Do not wait for them to talk first. This visit is only for ' +
    niche +
    '. Do not quote or advise on any other kind of work.'
  );
}

export function resumeGreetingInstructions(): string {
  return 'The call just reconnected after a short signal drop. Say only one short, calm line such as "Back with you, go ahead whenever you are ready." Do not greet again or repeat earlier questions. Then wait for them.';
}
