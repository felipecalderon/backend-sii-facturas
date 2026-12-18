import { FiscalValidationError } from '../../domain/dte/errors/fiscal-domain.error.js';

const santiagoClock = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Santiago',
  calendar: 'iso8601',
  numberingSystem: 'latn',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23'
});

export function formatSiiTimestamp(date: Date): string {
  const parts = Object.fromEntries(
    santiagoClock.formatToParts(date).map(({ type, value }) => [type, value])
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

export function formatSiiDate(date: Date): string {
  return formatSiiTimestamp(date).slice(0, 10);
}

export function readSiiTimestamp(xml: string, tag: 'TSTED' | 'TmstFirma'): string {
  const timestamp = xml.match(new RegExp(
    `<${tag}>([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2})</${tag}>`
  ))?.[1];
  if (!timestamp) {
    throw new FiscalValidationError(`El XML del DTE no contiene un ${tag} válido`);
  }
  return timestamp;
}
