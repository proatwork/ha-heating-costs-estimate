/** Form building, input reading and error display shared by the views. */
import type { ApiError } from '../shared/api.js';
import { h } from './dom.js';
import { describeError, errorMessage, STRINGS } from './strings.js';

let nextId = 0;

/** A unique element ID, so two forms on one page never share an ID. */
export function uid(prefix: string): string {
  nextId += 1;
  return `${prefix}-${nextId}`;
}

/** "schedule[0].start" and "schedule.0.start" belong to the field "schedule". */
const FIELD_ROOT = /^[^.[]+/;

function fieldRoot(field: string | undefined): string | undefined {
  return field === undefined ? undefined : (field.match(FIELD_ROOT)?.[0] ?? field);
}

interface Slot {
  label: string;
  element: HTMLElement;
  control?: HTMLElement;
}

/**
 * Shows API errors. An error of a field that has a slot goes next to that field; every other
 * error, and every CSV line error (sorted by line), goes to the general list.
 */
export class ErrorDisplay {
  readonly general = h('ul', { class: 'errors', role: 'alert' });
  private readonly slots = new Map<string, Slot>();

  /** The slot of one field. Put the returned element next to the field's control. */
  slot(field: string, label: string, control?: HTMLElement): HTMLElement {
    const element = h('div', { class: 'field-error', id: uid('error') });
    if (control) describe(control, element.id);
    this.slots.set(field, { label, element, control });
    return element;
  }

  clear(): void {
    this.general.replaceChildren();
    for (const { element, control } of this.slots.values()) {
      element.replaceChildren();
      control?.removeAttribute('aria-invalid');
    }
  }

  /** Shows `errors`. An empty list means the request failed without error codes. */
  show(errors: ApiError[]): void {
    this.clear();
    if (errors.length === 0) {
      this.general.append(h('li', {}, [STRINGS.requestFailed]));
      return;
    }
    const sorted = [...errors].sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
    let inSlot = false;
    for (const error of sorted) {
      const root = fieldRoot(error.field);
      const slot =
        error.line === undefined && root !== undefined ? this.slots.get(root) : undefined;
      if (slot) {
        const message = errorMessage(error.code);
        const shown = [...slot.element.children].some((p) => p.textContent === message);
        if (!shown) slot.element.append(h('p', {}, [message]));
        slot.control?.setAttribute('aria-invalid', 'true');
        inSlot = true;
      } else {
        const label = root === undefined ? undefined : this.slots.get(root)?.label;
        this.general.append(h('li', {}, [describeError(error, label)]));
      }
    }
    if (inSlot) this.general.prepend(h('li', {}, [STRINGS.fieldsInvalid]));
  }
}

/** Adds `id` to `element`'s aria-describedby, keeping any ID already there, without repeats. */
function describe(element: HTMLElement, id: string): void {
  const ids = (element.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  if (!ids.includes(id)) ids.push(id);
  element.setAttribute('aria-describedby', ids.join(' '));
}

/** A line explaining what a field does, read out with the field it describes. */
function helpLine(text: string, describes: HTMLElement): HTMLElement {
  const element = h('p', { class: 'field-help', id: uid('help') }, [text]);
  describe(describes, element.id);
  return element;
}

/** A labelled field: label, optional help line, control and the control's error slot. */
export function fieldRow(
  label: string,
  control: HTMLElement,
  errors?: ErrorDisplay,
  field?: string,
  help?: string,
): HTMLElement {
  if (!control.id) control.id = uid('field');
  // Before the slot, so the help is read before any error message.
  const hint = help === undefined ? null : helpLine(help, control);
  const slot = errors && field ? errors.slot(field, label, control) : null;
  return h('div', { class: 'field' }, [
    h('label', { for: control.id }, [label]),
    hint,
    control,
    slot,
  ]);
}

/** A group of controls under one legend (the entity pickers, the schedule editor). */
export function fieldGroup(
  legend: string,
  content: HTMLElement[],
  errors?: ErrorDisplay,
  field?: string,
  help?: string,
): HTMLElement {
  const group = h('fieldset', { class: 'field-group' });
  const hint = help === undefined ? null : helpLine(help, group);
  const slot = errors && field ? errors.slot(field, legend) : null;
  group.append(h('legend', {}, [legend]));
  if (hint) group.append(hint);
  for (const child of content) group.append(child);
  if (slot) group.append(slot);
  return group;
}

/** A line explaining what a whole section does, under its heading. */
export function sectionHelp(text: string): HTMLElement {
  return h('p', { class: 'section-help' }, [text]);
}

/** Collects values from inputs, and an ApiError for each value that is empty or not valid. */
export class FormReader {
  readonly errors: ApiError[] = [];

  /** A number. Empty gives null when `optional`, else a `required` error. */
  number(input: HTMLInputElement, field: string, optional = false): number | null {
    const text = input.value.trim();
    if (input.validity.badInput) return this.fail('invalid_number', field);
    if (text === '') return optional ? null : this.fail('required', field);
    const value = Number(text);
    return Number.isFinite(value) ? value : this.fail('invalid_number', field);
  }

  /** A required number; NaN after an error (the request is not sent then). */
  requiredNumber(input: HTMLInputElement, field: string): number {
    return this.number(input, field) ?? Number.NaN;
  }

  /** A required text value (dates, times). Empty gives a `required` error. */
  text(input: HTMLInputElement, field: string): string {
    const text = input.value.trim();
    if (text === '') this.fail('required', field);
    return text;
  }

  get ok(): boolean {
    return this.errors.length === 0;
  }

  private fail(code: ApiError['code'], field: string): null {
    this.errors.push({ code, field });
    return null;
  }
}

/** A status line for success messages. */
export function statusLine(): HTMLElement {
  return h('p', { class: 'status', role: 'status' });
}
